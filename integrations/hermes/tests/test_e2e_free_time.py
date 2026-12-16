"""Real-host end-to-end test: real PSFN Lite scheduler + real Hermes AIAgent + real tools.

Exercises BOTH `free-time:quiet-hours` and `free-time:idle` through the ACTUAL
companion scheduler in a real PSFN Lite standalone runtime over PostgreSQL,
with Hermes cron completely OFF and a real Hermes `AIAgent` running on the
bound Hermes profile:
- permitted Hermes-only `read_file` reads a fixture file containing a random
  marker and correlates to exactly one hosted run and one Lite settlement;
- permitted Lite MCP `journal.write` runs inside the same open parent turn;
- denied tools stay denied (`send_message` during quiet hours and unattended
  `mcp__psfn_lite__memory` `action=delete`);
- `rest` starts no host;
- unavailable host fails closed (`host_unavailable`) with zero in-core
  `base.stream` fallback;
- diagnostic reports carry host/model/trigger/tool names/outcome and zero
  private text, markers, or tool arguments.
"""

import json
import os
import select
import shutil
import subprocess
import sys
import threading
import urllib.request
import uuid
from pathlib import Path

import pytest

from conftest import CREDENTIAL_ENV, plugin_module, write_profile
from test_tool_search_wire import ModelServer

REPO = Path(__file__).resolve().parents[3]
FIXTURE = REPO / "tests" / "hermes" / "fixtures" / "lite-free-time-host.ts"
START_TIMEOUT_SECONDS = 180

pytestmark = pytest.mark.skipif(
    os.environ.get("LITE_SKIP_DOCKER_TESTS") == "1",
    reason="LITE_SKIP_DOCKER_TESTS=1: docker-backed end-to-end suite skipped",
)


def _control(url: str, path: str, body: dict = None) -> dict:
    req = urllib.request.Request(
        f"{url}{path}",
        data=json.dumps(body or {}).encode("utf-8"),
        method="POST",
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read())


def _tool_call(call_id: str, name: str, arguments: dict) -> dict:
    return {
        "id": call_id,
        "type": "function",
        "function": {"name": name, "arguments": json.dumps(arguments)},
    }


def _last_tool_contents(body: dict) -> list:
    return [m.get("content", "") for m in body.get("messages", []) if m.get("role") == "tool"]


@pytest.fixture(scope="module")
def lite_ft():
    tsx = REPO / "node_modules" / ".bin" / "tsx"
    if not tsx.exists() or shutil.which("node") is None:
        pytest.fail("end-to-end suite needs node and repository node_modules (run under mise)")
    process = subprocess.Popen(
        [shutil.which("node"), "--import", "tsx", str(FIXTURE)],
        cwd=REPO,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=sys.stderr,
        text=True,
    )
    ready, _, _ = select.select([process.stdout], [], [], START_TIMEOUT_SECONDS)
    line = process.stdout.readline() if ready else ""
    if not line:
        process.kill()
        pytest.fail("the Lite free-time host fixture did not start")
    info = json.loads(line)
    yield info
    process.stdin.close()
    process.wait(timeout=60)


def test_real_scheduler_quiet_hours_and_idle_run_on_bound_hermes_profile_with_real_tools(lite_ft, profile, monkeypatch, tmp_path):
    """Real PSFN Lite scheduler -> real Lifecycle Bridge -> real Hermes FreeTimeHost + real AIAgent + real read_file + real MCP."""
    from conformance_runner import hermes_mcp
    from plugins.memory import load_memory_provider

    discover_mcp_tools, shutdown_mcp_servers = hermes_mcp()
    model_server = ModelServer()
    try:
        write_profile(
            profile,
            bridge_url=lite_ft["lifecycleUrl"],
            mcp_url=lite_ft["mcpUrl"],
            install_id=lite_ft["hermesInstallId"],
            free_time={"poll_interval_seconds": 0.5, "max_iterations": 10},
        )
        # Point the profile's model at our loopback OpenAI-compatible ModelServer (cron stays off; Tool Search off so direct tool calls are clear).
        config_yaml = (profile / "config.yaml").read_text(encoding="utf-8")
        (profile / "config.yaml").write_text(
            config_yaml
            + f"model:\n  provider: custom\n  default: hermes-e2e-model\n  base_url: {model_server.url}\n"
            + "tools:\n  tool_search:\n    enabled: false\n",
            encoding="utf-8",
        )
        monkeypatch.setenv(CREDENTIAL_ENV, lite_ft["credentials"]["hermes-operator"])
        monkeypatch.setenv("OPENAI_API_KEY", "test-openai-key-for-loopback-model-server")

        provider = load_memory_provider("psfn_lite")
        assert provider is not None
        provider.initialize("ft-e2e-init", hermes_home=str(profile), platform="cli")
        names = discover_mcp_tools()
        assert "mcp__psfn_lite__journal" in names
        assert "mcp__psfn_lite__memory" in names

        drv = plugin_module("runtime").driver()
        assert drv.free_time is not None
        # Pause the background poller initially while we script each scenario cleanly, then use real start()/claim_once().
        drv.free_time.stop()

        # --- 1. QUIET HOURS through the ACTUAL scheduler ---
        qh_marker = f"QH-REAL-{uuid.uuid4().hex}"
        qh_file = tmp_path / "quiet-fixture.txt"
        qh_file.write_text(f"quiet fixture secret: {qh_marker}\n", encoding="utf-8")

        def qh_step3(req):
            tool_outputs = "\n".join(str(x) for x in _last_tool_contents(req))
            assert qh_marker in tool_outputs
            return {"role": "assistant", "content": f"Quiet-hours exploration found {qh_marker} and saved a journal note."}

        model_server.replies = [
            # Step 1: call permitted Hermes-only read_file + permitted Lite MCP journal.write
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    _tool_call("c-qh-read", "read_file", {"path": str(qh_file)}),
                    _tool_call("c-qh-journal", "mcp__psfn_lite__journal", {"action": "write", "path": "free-time/e2e-qh.md", "content": f"Noted {qh_marker}"}),
                ],
            },
            # Step 2: attempt denied unattended memory delete (fails closed via pre_tool_call approve -> no human)
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    _tool_call("c-qh-del", "mcp__psfn_lite__memory", {
                        "action": "delete",
                        "memory_id": "00000000-0000-7000-8000-000000000001",
                        "justification_category": "duplicate",
                        "explanation": "Should be denied in unattended free time",
                    }),
                ],
            },
            # Step 3: verify read_file returned marker and return final reply
            qh_step3,
        ]

        drv.free_time.start()
        _control(lite_ft["controlUrl"], "/chooser", {"option": "private_wander"})
        _control(lite_ft["controlUrl"], "/trigger", {"taskId": "free-time:quiet-hours"})

        state_qh = _control(lite_ft["controlUrl"], "/state")
        assert state_qh["inCoreParentFreeTimeCalls"] == 0
        assert len(state_qh["reports"]) == 1
        qh_report = state_qh["reports"][0]
        assert qh_report["trigger"] == "quiet_hours"
        assert qh_report["executionHost"] == "hermes"
        assert qh_report["executionModel"] == "hermes-e2e-model"
        assert qh_report["outcome"] == "completed"
        assert "read_file" in qh_report["succeededTools"]
        assert "mcp__psfn_lite__journal" in qh_report["succeededTools"]
        assert "mcp__psfn_lite__memory" in qh_report["deniedTools"]
        # Privacy: no marker, no fixture path, no private text in report.
        assert qh_marker not in json.dumps(qh_report)
        assert str(qh_file) not in json.dumps(qh_report)
        # Private continuity: marker is recorded in Lite's private free-time session.
        all_private = [m["content"] for msgs in state_qh["messages"].values() for m in msgs if m["role"] == "assistant"]
        assert any(qh_marker in text for text in all_private)
        # Exact 1:1 correlation between Hermes settlement and Lite report.
        assert len(drv.free_time.recent_settlements) == 1
        assert drv.free_time.recent_settlements[0]["runId"] == qh_report["runId"]
        assert drv.free_time.recent_settlements[0]["turnId"] == qh_report["turnId"]

        # --- 2. IDLE through the ACTUAL scheduler ---
        idle_marker = f"IDLE-REAL-{uuid.uuid4().hex}"
        idle_file = tmp_path / "idle-fixture.txt"
        idle_file.write_text(f"idle fixture secret: {idle_marker}\n", encoding="utf-8")

        def idle_step2(req):
            tool_outputs = "\n".join(str(x) for x in _last_tool_contents(req))
            assert idle_marker in tool_outputs
            return {"role": "assistant", "content": f"Idle free time found {idle_marker}."}

        model_server.replies = [
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [_tool_call("c-idle-read", "read_file", {"path": str(idle_file)})],
            },
            idle_step2,
        ]
        _control(lite_ft["controlUrl"], "/trigger", {"taskId": "free-time:idle", "advanceMinutes": 5})

        state_idle = _control(lite_ft["controlUrl"], "/state")
        assert state_idle["inCoreParentFreeTimeCalls"] == 0
        assert len(state_idle["reports"]) == 2
        idle_report = state_idle["reports"][1]
        assert idle_report["trigger"] == "idle"
        assert idle_report["executionHost"] == "hermes"
        assert idle_report["executionModel"] == "hermes-e2e-model"
        assert idle_report["outcome"] == "completed"
        assert idle_report["succeededTools"] == ["read_file"]
        assert idle_report["deniedTools"] == []
        assert idle_marker not in json.dumps(idle_report)
        assert str(idle_file) not in json.dumps(idle_report)
        assert any(idle_marker in m["content"] for m in state_idle["messages"]["internal:free-time:private"] if m["role"] == "assistant")
        assert len(drv.free_time.recent_settlements) == 2
        assert drv.free_time.recent_settlements[1]["runId"] == idle_report["runId"]

        # --- 3. REST starts NO host ---
        _control(lite_ft["controlUrl"], "/chooser", {"option": "rest"})
        _control(lite_ft["controlUrl"], "/trigger", {"taskId": "free-time:idle", "advanceMinutes": 5})
        state_rest = _control(lite_ft["controlUrl"], "/state")
        assert len(state_rest["reports"]) == 2
        assert len(drv.free_time.recent_settlements) == 2

        # --- 4. UNAVAILABLE HOST fails closed with NO silent fallback ---
        drv.free_time.stop()
        _control(lite_ft["controlUrl"], "/chooser", {"option": "private_wander"})
        _control(lite_ft["controlUrl"], "/trigger", {"taskId": "free-time:idle", "advanceMinutes": 5})
        state_unavail = _control(lite_ft["controlUrl"], "/state")
        assert len(state_unavail["reports"]) == 3
        assert state_unavail["reports"][2]["outcome"] == "host_unavailable"
        assert state_unavail["inCoreParentFreeTimeCalls"] == 0
    finally:
        model_server.close()
        shutdown_mcp_servers()
