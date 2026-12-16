"""Contract tests for hosted free-time parent turns inside the pinned Hermes plugin.

Exercises Hermes's real plugin hooks (pre_llm_call, pre_tool_call, post_tool_call,
post_llm_call, on_session_end), real Hermes tool dispatch (`model_tools.handle_function_call`
with real `read_file`), unattended approval fail-closed enforcement, quiet-hours
outward messaging denial, idempotent settle retries, heartbeat cancellation,
and foreground preemption.
"""

import json
import threading
import time
import uuid

import pytest

from conftest import INSTALL_ID, plugin_module, write_profile


def fire(name, **kwargs):
    from hermes_cli.lifecycle import invoke_hook

    return invoke_hook(name, **kwargs)


def make_claim(*, trigger="idle", turn_index=0, lease_ms=60_000, turn_timeout_ms=60_000, prompt="[Free time]\nRead the fixture."):
    run_id = str(uuid.uuid4())
    return {
        "runId": run_id,
        "turnId": f"0195b800-0000-7000-8000-{uuid.uuid4().hex[:12]}",
        "channelId": "internal:free-time:private",
        "trigger": trigger,
        "turnIndex": turn_index,
        "runCredential": f"ft-cred-{uuid.uuid4().hex}",
        "leaseMs": lease_ms,
        "turnTimeoutMs": turn_timeout_ms,
        "maxIterations": 10,
        "context": {
            "systemPrompt": "You are Lumen in private free time.",
            "messages": [{"role": "user", "text": prompt, "messageClass": "conversation"}],
            "tools": ["memory", "journal", "orient"],
            "toolChoice": None,
        },
    }


@pytest.fixture
def free_time_profile(profile, bridge):
    """Profile with hosted free time configured; background poller stopped so tests drive claim_once deterministically."""
    write_profile(profile, bridge_url=bridge.url, free_time={"poll_interval_seconds": 1.0, "max_iterations": 15})
    bridge.handlers["free-time/claim"] = lambda _route, _body: (200, {"run": None})
    bridge.handlers["free-time/heartbeat"] = lambda _route, _body: (200, {"status": "active", "reason": None})
    bridge.handlers["free-time/settle"] = lambda _route, body: (200, {
        "runId": "settled-run",
        "turnId": "settled-turn",
        "outcome": "completed" if body["outcome"]["kind"] == "completed" and body["execution"]["tools"]["succeeded"] else (
            "completed_no_tools" if body["outcome"]["kind"] == "completed" else body["outcome"]["kind"]
        ),
    })
    from plugins.memory import load_memory_provider

    provider = load_memory_provider("psfn_lite")
    assert provider is not None
    provider.initialize("ft-init", hermes_home=str(profile), platform="cli")
    drv = plugin_module("runtime").driver()
    assert drv.free_time is not None
    drv.free_time.stop()
    return drv


def test_permitted_hermes_read_file_and_denied_tools_report_sanitized_metadata(free_time_profile, bridge, tmp_path):
    from model_tools import handle_function_call

    marker = f"MARKER-{uuid.uuid4().hex}"
    fixture = tmp_path / "secret-fixture.txt"
    fixture.write_text(f"fixture line: {marker}\n", encoding="utf-8")

    claim = make_claim(trigger="quiet_hours")
    claims = [claim]
    bridge.handlers["free-time/claim"] = lambda _route, _body: (200, {"run": claims.pop(0) if claims else None})

    def runner(home, run):
        run.model = "test/hermes-free-time-model"
        # 1. pre_llm_call injects claimed Lite context without calling foreground prepare.
        [pre] = fire("pre_llm_call", session_id=run.session_id, task_id="ft", turn_id=f"{run.session_id}:t1",
                     user_message="[Free time]", conversation_history=[], is_first_turn=True, model=run.model, platform="free_time")
        assert "[system note: companion context]" in pre["context"]
        assert "You are Lumen in private free time." in pre["context"]
        # 2. Permitted Hermes-only read_file returns the random marker through real Hermes dispatch.
        read_raw = handle_function_call("read_file", {"path": str(fixture)}, task_id="ft", session_id=run.session_id, tool_call_id="c-read")
        assert marker in read_raw
        # 3. Denied quiet-hours outward messaging tool stays denied.
        denied_msg = handle_function_call("send_message", {"target": "telegram:1", "message": "wake up"}, task_id="ft", session_id=run.session_id, tool_call_id="c-msg")
        assert "BLOCKED" in denied_msg
        # 4. Denied memory delete inside unattended free time fails closed (no human to approve).
        with plugin_module("free_time")._unattended_approval_context():
            denied_del = handle_function_call(
                "mcp__psfn_lite__memory",
                {"action": "delete", "memory_id": "mem-1", "justification_category": "duplicate", "explanation": "test"},
                task_id="ft",
                session_id=run.session_id,
                tool_call_id="c-del",
            )
        assert "BLOCKED" in denied_del
        reply = f"Read marker {marker} from the fixture."
        fire("post_llm_call", session_id=run.session_id, task_id="ft", turn_id=f"{run.session_id}:t1",
             user_message="", assistant_response=reply, conversation_history=[], model=run.model, platform="free_time")
        fire("on_session_end", session_id=run.session_id, task_id="ft", turn_id=f"{run.session_id}:t1",
             completed=True, failed=False, interrupted=False, turn_exit_reason="text_response", model=run.model, platform="free_time")
        return {"completed": True, "failed": False, "interrupted": False, "api_calls": 2, "final_response": reply}

    free_time_profile.free_time._runner = runner
    answer = free_time_profile.free_time.claim_once(wait_ms=0)
    assert answer is not None
    # No foreground prepare or foreground settle was called.
    assert bridge.bodies("prepare") == []
    assert bridge.bodies("settle") == []
    # Exactly one settle with sanitized tool names (no file path, no marker in execution metadata).
    [settled] = bridge.bodies("free-time/settle")
    assert settled["hermesInstallId"] == INSTALL_ID
    assert settled["runCredential"] == claim["runCredential"]
    assert settled["execution"] == {
        "host": "hermes",
        "model": "test/hermes-free-time-model",
        "apiCalls": 2,
        "tools": {
            "attempted": ["read_file", "send_message", "mcp__psfn_lite__memory"],
            "succeeded": ["read_file"],
            "denied": ["send_message", "mcp__psfn_lite__memory"],
        },
    }
    assert marker not in json.dumps(settled["execution"])
    assert str(fixture) not in json.dumps(settled["execution"])
    assert settled["outcome"] == {"kind": "completed", "reply": f"Read marker {marker} from the fixture."}


def test_settle_retries_on_transient_error_and_distinguishes_stopped_no_tool_and_failed(free_time_profile, bridge):
    attempts = {"count": 0}
    real_settle = bridge.handlers["free-time/settle"]

    def flaky_settle(route, body):
        attempts["count"] += 1
        if attempts["count"] == 1:
            return 503, {"error": {"kind": "unavailable", "capability": "bridge", "detail": "busy"}}
        return real_settle(route, body)

    bridge.handlers["free-time/settle"] = flaky_settle

    # 1. Completed with no tools + transient settle retry.
    claim1 = make_claim(trigger="idle")
    free_time_profile.free_time._runner = lambda _h, run: {"completed": True, "failed": False, "interrupted": False, "api_calls": 1, "final_response": "Thought quietly."}
    ans1 = free_time_profile.free_time.run_claimed(claim1)
    assert attempts["count"] == 2
    assert ans1["outcome"] == "completed_no_tools"

    # 2. Stopped ("silent") maps to outcome kind "stopped".
    claim2 = make_claim(trigger="idle", turn_index=1)
    free_time_profile.free_time._runner = lambda _h, run: {"completed": True, "failed": False, "interrupted": False, "api_calls": 1, "final_response": "silent"}
    free_time_profile.free_time.run_claimed(claim2)
    assert bridge.bodies("free-time/settle")[-1]["outcome"] == {"kind": "stopped"}

    # 3. Failed agent maps to outcome kind "failed".
    claim3 = make_claim(trigger="idle", turn_index=2)
    free_time_profile.free_time._runner = lambda _h, run: {"completed": False, "failed": True, "interrupted": False, "api_calls": 1, "error": "provider_error", "final_response": None}
    free_time_profile.free_time.run_claimed(claim3)
    assert bridge.bodies("free-time/settle")[-1]["outcome"]["kind"] == "failed"


def test_heartbeat_cancel_and_foreground_preemption_interrupt_running_free_time(free_time_profile, bridge):
    # 1. Heartbeat cancel_requested interrupts the running agent.
    claim = make_claim(trigger="idle", lease_ms=120)
    bridge.handlers["free-time/heartbeat"] = lambda _route, _body: (200, {"status": "cancel_requested", "reason": "preempted"})
    interrupted = threading.Event()

    class StubAgent:
        def interrupt(self, _reason):
            interrupted.set()

    def slow_runner(_home, run):
        run.agent = StubAgent()
        run.model = "test/model"
        interrupted.wait(timeout=5.0)
        return {"completed": False, "failed": False, "interrupted": True, "api_calls": 1, "final_response": None}

    free_time_profile.free_time._runner = slow_runner
    free_time_profile.free_time.run_claimed(claim)
    assert interrupted.is_set()
    assert bridge.bodies("free-time/settle")[-1]["outcome"] == {"kind": "cancelled", "reason": "preempted"}

    # 2. Foreground turn on the same profile immediately preempts an active free-time run before calling prepare.
    bridge.handlers["free-time/heartbeat"] = lambda _route, _body: (200, {"status": "active", "reason": None})
    started = threading.Event()
    fg_interrupted = threading.Event()

    class FgStubAgent:
        def interrupt(self, _reason):
            fg_interrupted.set()

    def waiting_runner(_home, run):
        run.agent = FgStubAgent()
        run.model = "test/model"
        started.set()
        fg_interrupted.wait(timeout=5.0)
        return {"completed": False, "failed": False, "interrupted": True, "api_calls": 1, "final_response": None}

    free_time_profile.free_time._runner = waiting_runner
    worker = threading.Thread(target=free_time_profile.free_time.run_claimed, args=(make_claim(trigger="idle"),), daemon=True)
    worker.start()
    assert started.wait(timeout=5.0)

    [fg_ctx] = fire("pre_llm_call", session_id="chat-1", task_id="t", turn_id="chat-1:t1", user_message="Hi!",
                    conversation_history=[], is_first_turn=True, model="m", platform="cli", parent_session_id="", sender_id="")
    worker.join(timeout=5.0)
    assert fg_interrupted.is_set()
    assert not worker.is_alive()
    assert "[system note: companion context]" in fg_ctx["context"]
    assert len(bridge.bodies("prepare")) == 1
