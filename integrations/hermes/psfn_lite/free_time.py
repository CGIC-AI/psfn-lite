"""Hosted execution for Lite-initiated parent free-time turns on the bound Hermes profile.

Lite retains the chooser, timing, privacy, continuity, rest, return-note
projection and budgets. When both Lite (`lifecycle.freeTime`) and the bound
Hermes profile (`psfn-lite.json` `free_time`) enable hosted free time:

- this module polls `free-time/claim` over the lifecycle bridge with the
  profile's standing credential and Hermes install id;
- each claimed parent turn runs inside the bound Hermes profile with the
  profile's normal tools, MCP servers and unattended approval policy (no
  approval bypass, no duplicate cron, and quiet-hours blocks outward
  messaging);
- companion MCP tool calls route back into Lite's open parent free-time turn
  through the normal `pre_tool_call` gate, while memory deletions remain
  approval-gated and fail closed without a human;
- a heartbeat thread renews the lease and interrupts the running agent when
  Lite preempts or ends the run (for example when a foreground turn arrives);
- on completion, stop, cancellation or failure, the host settles once with
  idempotent retries and reports only sanitized metadata (execution host/model,
  trigger, attempted/succeeded/denied tool names and outcome — never private
  text or tool arguments).
"""

import contextlib
import json
import logging
import os
import re
import threading
import time
from pathlib import Path

from .bridge import BridgeError
from .outcomes import failure

logger = logging.getLogger(__name__)

HOST_NAME = "hermes"
#: Outward messaging tools blocked during quiet-hours free time.
QUIET_HOURS_BLOCKED_TOOLS = frozenset({"send_message"})
#: Toolsets always excluded from unattended hosted free time (interactive prompts and duplicate cron).
ALWAYS_DISABLED_TOOLSETS = ("clarify", "cronjob")
QUIET_HOURS_DISABLED_TOOLSETS = ("messaging",)
_TOOL_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$")
_REASON_CLEAN_RE = re.compile(r"[^a-z0-9_ .:-]")
_SETTLE_RETRIES = 3
_MAX_WAIT_MS = 25_000


def _clean_tool_name(name) -> "str | None":
    if not isinstance(name, str):
        return None
    stripped = name.strip()
    return stripped if _TOOL_NAME_RE.match(stripped) else None


def _unique_append(items: list, value: str) -> None:
    if value not in items:
        items.append(value)


def classify_tool_outcome(status, result) -> str:
    """Classifies one tool call into 'denied', 'succeeded', or 'failed' without retaining result text."""
    if status == "blocked":
        return "denied"
    if _result_is_denied(result):
        return "denied"
    if status == "ok":
        return "succeeded"
    return "failed"


def _result_is_denied(result) -> bool:
    """True when a tool returned a policy, approval, capability or quiet-hours denial."""
    value = result
    text = ""
    for _ in range(3):
        if isinstance(value, str):
            text = value
            try:
                value = json.loads(value)
                continue
            except ValueError:
                break
        if isinstance(value, dict):
            if value.get("approved") is False:
                return True
            if value.get("status") in ("blocked", "denied", "approval_required", "pending_approval"):
                return True
            err = value.get("error")
            if isinstance(err, dict):
                if err.get("kind") == "denied":
                    return True
                value = err
                continue
            if isinstance(err, str):
                text = err
            elif isinstance(value.get("message"), str):
                text = value["message"]
        break
    lowered = text.lower()
    if not lowered:
        return False
    return (
        lowered.startswith("blocked:")
        or "blocked:" in lowered
        or "requires approval" in lowered
        or "not permitted" in lowered
        or "permission denied" in lowered
        or "capability denied" in lowered
        or "quiet-hours" in lowered
        or "quiet hours" in lowered
        or "user has not consented" in lowered
        or "command flagged as dangerous" in lowered
        or "denied by" in lowered
    )


class FreeTimeRunState:
    """Mutable state of one claimed hosted free-time parent turn while Hermes runs it."""

    def __init__(self, claim: dict):
        self.run_id = str(claim["runId"])
        self.turn_id = str(claim["turnId"])
        self.channel_id = str(claim["channelId"])
        self.trigger = str(claim["trigger"])
        self.turn_index = int(claim.get("turnIndex", 0))
        self.credential = str(claim["runCredential"])
        self.lease_seconds = max(0.05, float(claim["leaseMs"]) / 1000.0)
        self.turn_timeout_seconds = max(0.1, float(claim["turnTimeoutMs"]) / 1000.0)
        self.max_iterations = int(claim["maxIterations"])
        self.context = claim.get("context") if isinstance(claim.get("context"), dict) else {}
        self.session_id = f"psfn-free-time-{self.run_id}"
        self._lock = threading.RLock()
        self.agent = None
        self.model = None
        self.api_calls = 0
        self.reply = None
        self.ended = None
        self.cancel_reason = None
        self.session_ended = False
        self.session_completed = False
        self.session_failed = False
        self.session_interrupted = False
        self.session_exit_reason = ""
        self.attempted_tools = []
        self.succeeded_tools = []
        self.denied_tools = []

    def record_attempted(self, tool_name) -> None:
        clean = _clean_tool_name(tool_name)
        if clean is None:
            return
        with self._lock:
            _unique_append(self.attempted_tools, clean)

    def record_denied(self, tool_name) -> None:
        clean = _clean_tool_name(tool_name)
        if clean is None:
            return
        with self._lock:
            _unique_append(self.attempted_tools, clean)
            _unique_append(self.denied_tools, clean)

    def record_post_tool(self, tool_name, status, result) -> None:
        clean = _clean_tool_name(tool_name)
        if clean is None:
            return
        verdict = classify_tool_outcome(status, result)
        with self._lock:
            _unique_append(self.attempted_tools, clean)
            if verdict == "denied":
                _unique_append(self.denied_tools, clean)
            elif verdict == "succeeded":
                _unique_append(self.succeeded_tools, clean)

    def set_reply(self, text: str) -> None:
        with self._lock:
            self.reply = text

    def set_session_end(self, *, completed: bool, failed: bool, interrupted: bool, reason: str) -> None:
        with self._lock:
            self.session_ended = True
            self.session_completed = bool(completed)
            self.session_failed = bool(failed)
            self.session_interrupted = bool(interrupted)
            self.session_exit_reason = str(reason or "")

    def mark_ended(self, reason: str) -> None:
        with self._lock:
            if self.ended is None:
                self.ended = reason
            agent = self.agent
        _interrupt_agent(agent, f"PSFN Lite ended free-time turn ({reason})")

    def cancel(self, reason: str) -> None:
        with self._lock:
            if self.cancel_reason is None:
                self.cancel_reason = reason
            if self.ended is None:
                self.ended = reason
            agent = self.agent
        _interrupt_agent(agent, f"PSFN Lite cancelled free-time turn ({reason})")

    def execution_metadata(self) -> dict:
        with self._lock:
            model = self.model if isinstance(self.model, str) and self.model.strip() else None
            return {
                "host": HOST_NAME,
                "model": model[:256] if model is not None else None,
                "apiCalls": max(0, int(self.api_calls)),
                "tools": {
                    "attempted": list(self.attempted_tools),
                    "succeeded": list(self.succeeded_tools),
                    "denied": list(self.denied_tools),
                },
            }


def _interrupt_agent(agent, reason: str) -> None:
    if agent is None:
        return
    for method_name in ("interrupt", "hard_interrupt"):
        method = getattr(agent, method_name, None)
        if callable(method):
            try:
                method(reason)
            except Exception:
                logger.debug("psfn_lite free-time agent interrupt raised", exc_info=True)
            return


def _last_user_prompt(context: dict) -> str:
    messages = context.get("messages")
    if isinstance(messages, list):
        for item in reversed(messages):
            if isinstance(item, dict) and item.get("role") == "user":
                text = item.get("text")
                if isinstance(text, str) and text.strip():
                    return text
    return "[Free time]"


@contextlib.contextmanager
def _profile_execution_context(home: str):
    """Binds the Hermes profile home, profile .env secrets, and unattended approval context for one free-time run."""
    from hermes_constants import reset_hermes_home_override, set_hermes_home_override

    home_token = set_hermes_home_override(str(home))
    secret_token = None
    reset_secret = None
    try:
        from agent.secret_scope import is_multiplex_active, reset_secret_scope, set_secret_scope

        if is_multiplex_active():
            secret_token = set_secret_scope(_load_profile_env(home))
            reset_secret = reset_secret_scope
    except Exception:
        pass

    env_cm = _unattended_approval_context()
    try:
        with env_cm:
            yield
    finally:
        if secret_token is not None and reset_secret is not None:
            reset_secret(secret_token)
        reset_hermes_home_override(home_token)


def _load_profile_env(home: str) -> dict:
    """Reads the profile's own .env file for secret-scoped execution without mutating os.environ."""
    env_path = Path(home) / ".env"
    if not env_path.is_file():
        return {}
    try:
        from dotenv import dotenv_values

        values = dotenv_values(str(env_path))
        return {k: v for k, v in values.items() if isinstance(k, str) and isinstance(v, str)}
    except Exception:
        parsed = {}
        try:
            for line in env_path.read_text(encoding="utf-8").splitlines():
                stripped = line.strip()
                if not stripped or stripped.startswith("#") or "=" not in stripped:
                    continue
                key, value = stripped.split("=", 1)
                parsed[key.strip()] = value.strip().strip("\"'")
        except OSError:
            return {}
        return parsed


@contextlib.contextmanager
def _unattended_approval_context():
    """Marks the current execution context as unattended so Hermes approvals fail closed without waiting on stdin."""
    try:
        import importlib

        session_ctx = importlib.import_module("gateway.session_context")
        ctx_manager = getattr(session_ctx, "session_context", None)
        if callable(ctx_manager):
            with ctx_manager({"HERMES_SINGLE_QUERY_SESSION": "1"}):
                yield
            return
    except Exception:
        pass
    previous = os.environ.get("HERMES_SINGLE_QUERY_SESSION")
    os.environ["HERMES_SINGLE_QUERY_SESSION"] = "1"
    try:
        yield
    finally:
        if previous is None:
            os.environ.pop("HERMES_SINGLE_QUERY_SESSION", None)
        else:
            os.environ["HERMES_SINGLE_QUERY_SESSION"] = previous


def _parse_disabled_toolsets(hermes_cfg: dict, trigger: str) -> list:
    agent_cfg = hermes_cfg.get("agent") if isinstance(hermes_cfg.get("agent"), dict) else {}
    raw = agent_cfg.get("disabled_toolsets")
    disabled = []
    if isinstance(raw, list):
        disabled.extend(str(item).strip() for item in raw if str(item).strip())
    elif isinstance(raw, str) and raw.strip():
        try:
            from agent.skill_utils import parse_config_string_list

            disabled.extend(str(item).strip() for item in parse_config_string_list(raw) if str(item).strip())
        except Exception:
            pass
    for name in ALWAYS_DISABLED_TOOLSETS:
        if name not in disabled:
            disabled.append(name)
    if trigger == "quiet_hours":
        for name in QUIET_HOURS_DISABLED_TOOLSETS:
            if name not in disabled:
                disabled.append(name)
    return disabled


def _resolve_profile_enabled_toolsets(hermes_cfg: dict, disabled: list):
    try:
        from hermes_cli.tools_config import _get_platform_tools

        selected = _get_platform_tools(hermes_cfg, "cli", include_default_mcp_servers=True)
        if isinstance(selected, (set, list, tuple)):
            return sorted(str(ts) for ts in selected if str(ts) not in disabled)
    except Exception:
        logger.debug("psfn_lite free-time toolset resolution fell back to profile defaults", exc_info=True)
    return None


def _resolve_profile_model(hermes_cfg: dict, runtime_info: dict) -> str:
    model_cfg = hermes_cfg.get("model")
    if isinstance(model_cfg, dict):
        candidate = model_cfg.get("default") or model_cfg.get("name")
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip()
    elif isinstance(model_cfg, str) and model_cfg.strip():
        return model_cfg.strip()
    for key in ("default_model", "model"):
        candidate = runtime_info.get(key)
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip()
    return os.environ.get("LLM_MODEL", "openai/gpt-4o-mini")


def _build_hermes_agent(home: str, run: FreeTimeRunState):
    """Builds a normal profile-bound Hermes AIAgent with full tools, MCP servers, and policy."""
    import inspect
    from hermes_cli.config import load_config
    from hermes_cli.runtime_provider import resolve_runtime_provider
    from run_agent import AIAgent

    hermes_cfg = load_config() or {}
    try:
        from tools.mcp_tool import discover_mcp_tools

        discover_mcp_tools()
    except Exception:
        logger.warning("psfn_lite free-time MCP discovery failed; continuing with available tools", exc_info=True)

    model_cfg = hermes_cfg.get("model") if isinstance(hermes_cfg.get("model"), dict) else {}
    requested_provider = model_cfg.get("provider") if isinstance(model_cfg.get("provider"), str) else None
    explicit_base_url = model_cfg.get("base_url") if isinstance(model_cfg.get("base_url"), str) else None
    runtime_info = resolve_runtime_provider(requested=requested_provider, explicit_base_url=explicit_base_url) or {}
    model_name = _resolve_profile_model(hermes_cfg, runtime_info)
    disabled = _parse_disabled_toolsets(hermes_cfg, run.trigger)
    enabled = _resolve_profile_enabled_toolsets(hermes_cfg, disabled)

    kwargs = {
        "model": model_name,
        "api_key": runtime_info.get("api_key"),
        "base_url": runtime_info.get("base_url"),
        "provider": runtime_info.get("provider"),
        "requested_provider": runtime_info.get("requested_provider"),
        "api_mode": runtime_info.get("api_mode"),
        "max_iterations": run.max_iterations,
        "enabled_toolsets": enabled,
        "disabled_toolsets": disabled,
        "quiet_mode": True,
        "skip_context_files": False,
        "load_soul_identity": True,
        "skip_memory": False,
        "skip_background_review": True,
        "platform": "free_time",
        "session_id": run.session_id,
    }
    accepted = set(inspect.signature(AIAgent.__init__).parameters)
    filtered = {k: v for k, v in kwargs.items() if k in accepted}
    agent = AIAgent(**filtered)
    agent.compression_enabled = False
    return agent


def run_hermes_profile_turn(home: str, run: FreeTimeRunState) -> dict:
    """Default real-host executor: runs one claimed free-time parent turn on the bound Hermes profile."""
    with _profile_execution_context(home):
        agent = _build_hermes_agent(home, run)
        run.agent = agent
        run.model = getattr(agent, "model", None) or getattr(agent, "model_name", None)
        if run.cancel_reason is not None:
            return {"completed": False, "failed": False, "interrupted": True, "api_calls": 0, "final_response": None}
        prompt = _last_user_prompt(run.context)
        result = agent.run_conversation(user_message=prompt, task_id=f"free-time-{run.run_id}")
        return result if isinstance(result, dict) else {"completed": False, "failed": True, "api_calls": 0, "final_response": None}


class FreeTimeHost:
    """Polls Lite's lifecycle bridge for parent free-time turns and runs them on the bound Hermes profile."""

    def __init__(self, client, *, home: str, instance: str, install: str, poll_interval_seconds: float, max_iterations: int, driver, notify, runner=None):
        self._client = client
        self._home = str(home)
        self._instance = instance
        self._install = install
        self._poll_interval = float(poll_interval_seconds)
        self._max_iterations = int(max_iterations)
        self._driver = driver
        self._notify = notify
        self._runner = runner or run_hermes_profile_turn
        self._lock = threading.RLock()
        self._stop_event = threading.Event()
        self._thread = None
        self._active_run = None
        self._active_done = threading.Event()
        self._active_done.set()
        self.recent_settlements = []

    def start(self) -> None:
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return
            self._stop_event.clear()
            self._thread = threading.Thread(target=self._poll_loop, name=f"psfn-lite-free-time-{self._instance}", daemon=True)
            self._thread.start()

    def stop(self, *, timeout: float = 5.0) -> None:
        self._stop_event.set()
        with self._lock:
            active = self._active_run
            thread = self._thread
        if active is not None:
            active.cancel("host_stopped")
        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=timeout)

    def preempt_for_foreground(self, *, wait_seconds: float = 2.0) -> None:
        """Yields any locally active hosted free-time run so a foreground user turn takes precedence."""
        with self._lock:
            active = self._active_run
            done = self._active_done
        if active is None:
            return
        active.cancel("preempted")
        done.wait(timeout=wait_seconds)

    def claim_once(self, *, wait_ms: int = 0):
        """Claims at most one waiting free-time turn and runs it; returns the settlement answer or None."""
        clamped_wait = max(0, min(int(wait_ms), _MAX_WAIT_MS))
        timeout = (clamped_wait / 1000.0) + 10.0 if clamped_wait > 0 else None
        answer = self._client.call(
            "free-time/claim",
            {
                "hostInstance": self._instance,
                "hermesInstallId": self._install,
                "maxIterations": self._max_iterations,
                "waitMs": clamped_wait,
            },
            timeout=timeout,
        )
        claim = answer.get("run")
        if not isinstance(claim, dict):
            return None
        return self.run_claimed(claim)

    def run_claimed(self, claim: dict):
        """Executes one claimed parent free-time turn with heartbeat renewal and idempotent settlement."""
        run = FreeTimeRunState(claim)
        with self._lock:
            self._active_run = run
            self._active_done = threading.Event()
        self._driver.register_free_time_run(run.session_id, run)
        hb_stop = threading.Event()
        hb_thread = threading.Thread(
            target=self._heartbeat_loop,
            args=(run, hb_stop),
            name=f"psfn-lite-ft-hb-{run.run_id[:8]}",
            daemon=True,
        )
        hb_thread.start()
        result = None
        run_error = None
        try:
            result = self._runner(self._home, run)
        except Exception as error:
            run_error = error
            logger.error("psfn_lite hosted free-time run %s raised %s", run.run_id, type(error).__name__)
        finally:
            hb_stop.set()
            hb_thread.join(timeout=2.0)
            self._driver.unregister_free_time_run(run.session_id)
            with self._lock:
                if self._active_run is run:
                    self._active_run = None
                self._active_done.set()

        settle_outcome = self._build_outcome(run, result, run_error)
        execution = run.execution_metadata()
        answer = self._settle_with_retry(run, execution, settle_outcome)
        logger.info(
            "psfn_lite hosted free-time run=%s turn=%s trigger=%s host=%s model=%s attempted=%d succeeded=%d denied=%d outcome=%s",
            run.run_id,
            run.turn_id,
            run.trigger,
            execution["host"],
            execution["model"],
            len(execution["tools"]["attempted"]),
            len(execution["tools"]["succeeded"]),
            len(execution["tools"]["denied"]),
            answer.get("outcome") if isinstance(answer, dict) else settle_outcome.get("kind"),
        )
        with self._lock:
            self.recent_settlements.append({"runId": run.run_id, "turnId": run.turn_id, "trigger": run.trigger, "execution": execution, "answer": answer})
            if len(self.recent_settlements) > 64:
                self.recent_settlements.pop(0)
        return answer

    def _poll_loop(self) -> None:
        wait_ms = max(100, min(int(self._poll_interval * 1000), _MAX_WAIT_MS))
        while not self._stop_event.is_set():
            try:
                self.claim_once(wait_ms=wait_ms)
            except BridgeError as error:
                if error.kind in ("unauthenticated", "denied") or error.reason in ("wrong_install", "free_time_not_admitted", "budget_exceeds_policy"):
                    logger.error("psfn_lite free-time host refused by bridge (%s): %s", error.kind, error)
                    self._notify(f"PSFN Lite hosted free-time polling stopped: {error}")
                    return
                logger.warning("psfn_lite free-time claim failed (%s): %s", error.kind, error)
                self._stop_event.wait(min(self._poll_interval, 5.0))
            except Exception as error:
                logger.error("psfn_lite free-time poll loop error: %s", type(error).__name__)
                self._stop_event.wait(min(self._poll_interval, 5.0))

    def _heartbeat_loop(self, run: FreeTimeRunState, stop: threading.Event) -> None:
        interval = max(min(run.lease_seconds / 3.0, 5.0), 0.05)
        deadline = time.monotonic() + run.turn_timeout_seconds
        while not stop.wait(interval):
            if time.monotonic() >= deadline:
                run.cancel("host_turn_timeout")
                return
            try:
                status = self._client.call(
                    "free-time/heartbeat",
                    {"hostInstance": self._instance, "hermesInstallId": self._install, "runCredential": run.credential},
                )
            except BridgeError as error:
                if error.kind in ("run_ended", "unknown_run"):
                    run.cancel("run_ended")
                    return
                logger.warning("psfn_lite free-time heartbeat for run %s failed: %s", run.run_id, error)
                continue
            if status.get("status") == "cancel_requested":
                reason = status.get("reason")
                run.cancel(reason if isinstance(reason, str) and reason else "cancelled")
                return

    def _build_outcome(self, run: FreeTimeRunState, result, run_error) -> dict:
        if isinstance(result, dict):
            calls = result.get("api_calls")
            if type(calls) is int and calls >= 0:
                run.api_calls = calls
        if run.cancel_reason is not None:
            reason = _sanitize_code(run.cancel_reason, fallback="cancelled")
            return {"kind": "cancelled", "reason": reason}
        if run_error is not None:
            return failure("hermes_runtime_error", f"Hermes free-time runner raised {type(run_error).__name__}")
        result = result if isinstance(result, dict) else {}
        if result.get("interrupted") or run.session_interrupted:
            return {"kind": "cancelled", "reason": "interrupted"}
        completed = result.get("completed")
        if completed is None:
            completed = run.session_completed if run.session_ended else True
        failed = bool(result.get("failed") or run.session_failed)
        if failed or not completed:
            shown = _REASON_CLEAN_RE.sub("", str(result.get("error") or run.session_exit_reason or "unspecified").lower())[:200] or "unspecified"
            return failure("hermes_turn_failed", f"Hermes ended the free-time turn: {shown}")
        reply = run.reply
        if not isinstance(reply, str) or not reply.strip():
            final = result.get("final_response")
            reply = final if isinstance(final, str) and final.strip() else None
        if reply is None:
            return failure("hermes_no_reply", "Hermes completed the free-time turn without a reply")
        if reply.strip().lower() == "silent":
            return {"kind": "stopped"}
        return {"kind": "completed", "reply": reply}

    def _settle_with_retry(self, run: FreeTimeRunState, execution: dict, outcome_body: dict):
        body = {
            "hostInstance": self._instance,
            "hermesInstallId": self._install,
            "runCredential": run.credential,
            "execution": execution,
            "outcome": outcome_body,
        }
        last_error = None
        for attempt in range(_SETTLE_RETRIES):
            try:
                return self._client.call("free-time/settle", body)
            except BridgeError as error:
                if error.kind == "run_ended":
                    return {"runId": run.run_id, "turnId": run.turn_id, "outcome": "cancelled"}
                if not error.transient:
                    logger.error("psfn_lite free-time settle refused for run %s: %s", run.run_id, error)
                    self._notify(f"PSFN Lite refused hosted free-time settlement ({error}).")
                    return None
                last_error = error
                if attempt + 1 < _SETTLE_RETRIES:
                    time.sleep(min(0.2 * (attempt + 1), 1.0))
        logger.error("psfn_lite free-time settle unreachable for run %s: %s", run.run_id, last_error)
        self._notify(f"PSFN Lite did not receive hosted free-time settlement ({last_error}).")
        return None


def _sanitize_code(raw: str, *, fallback: str) -> str:
    cleaned = re.sub(r"[^a-z0-9_]", "_", str(raw or "").lower()).strip("_")
    if not cleaned or not cleaned[0].isalpha():
        return fallback
    return cleaned[:64]
