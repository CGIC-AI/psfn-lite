"""Hermes checkpoints through the installed provider while the bridge is unavailable."""

import sqlite3

import pytest

from conftest import plugin_module
from test_host_contract import end, fire, load_provider, turn


def unavailable(route, body):
    return 503, {"error": {"kind": "unavailable", "capability": "companion_turn"}}


def checkpoint(provider):
    from agent.memory_manager import MemoryManager

    manager = MemoryManager()
    manager.add_provider(provider)
    manager.on_pre_compress([], evidence_messages=[], require_checkpoint=True)


def test_offline_compaction_preserves_the_current_turn_and_replays_after_rotation_and_restart(profile, bridge):
    warnings = []
    provider = load_provider()
    provider.initialize("sess-1", hermes_home=str(profile), warning_callback=warnings.append)
    bridge.handlers["prepare"] = unavailable
    fire("pre_llm_call", **turn(message="remember the seeds"))
    original = bridge.bodies("prepare")[0]
    checkpoint(provider)
    provider.on_session_switch("rotated", reason="compression")
    fire("post_llm_call", session_id="rotated", turn_id="sess-1:task:aa", assistant_response="marigolds")
    fire("on_session_end", **end(session="rotated"))
    runtime = plugin_module("runtime")
    [queued] = runtime.driver().ledger.pending_settlements()
    count = len(bridge.requests)
    checkpoint(provider)
    assert len(bridge.requests) == count
    assert runtime.driver().ledger.pending_settlements() == [queued]
    assert any("stored locally" in warning for warning in warnings)

    runtime.reset_for_tests()
    del bridge.handlers["prepare"]
    load_provider().initialize("rotated", hermes_home=str(profile))
    fire("pre_llm_call", **turn(session="rotated", turn_id="next"))
    assert bridge.bodies("prepare")[-2] == original
    [settled] = bridge.bodies("settle")
    assert settled["outcome"] == {"kind": "completed", "reply": "marigolds"}
    assert not runtime.driver().ledger.pending_settlements()


def test_checkpoint_transport_outage_after_a_confirmed_turn_is_reported(profile, bridge):
    warnings = []
    provider = load_provider()
    provider.initialize("sess-1", hermes_home=str(profile), warning_callback=warnings.append)
    fire("pre_llm_call", **turn())
    fire("on_session_end", **end(interrupted=True))
    bridge.close()
    checkpoint(provider)
    assert any("unavailable" in warning for warning in warnings)


@pytest.mark.parametrize("answer", [(401, {}), (403, {"error": {"kind": "denied"}}), (200, {"settled": [], "open": []})])
def test_explicit_refusal_or_incomplete_proof_is_never_an_outage(profile, bridge, answer):
    provider = load_provider()
    provider.initialize("sess-1", hermes_home=str(profile))
    fire("pre_llm_call", **turn())
    bridge.handlers["checkpoint"] = lambda route, body: answer
    with pytest.raises(plugin_module("bridge").BridgeError):
        checkpoint(provider)


@pytest.mark.parametrize("damage", ["missing", "payload", "scope"])
def test_a_broken_local_record_cannot_authorize_offline_compaction(profile, bridge, damage):
    provider = load_provider()
    provider.initialize("sess-1", hermes_home=str(profile))
    bridge.handlers["prepare"] = unavailable
    fire("pre_llm_call", **turn())
    ledger = plugin_module("runtime").driver().ledger
    if damage != "missing":
        fire("on_session_end", **end(interrupted=True))
    with sqlite3.connect(ledger.path) as db:
        if damage == "missing":
            db.execute("UPDATE events SET session_id='different'")
        elif damage == "payload":
            db.execute("UPDATE events SET payload=NULL")
        else:
            db.execute("UPDATE events SET scope='unknown'")
    with pytest.raises(plugin_module("bridge").BridgeError):
        checkpoint(provider)


def test_a_backlog_and_a_live_outage_add_no_network_calls_to_compaction(profile, bridge):
    provider = load_provider()
    provider.initialize("sess-1", hermes_home=str(profile))
    fire("pre_llm_call", **turn(turn_id="online"))
    fire("on_session_end", **end(turn_id="online", interrupted=True))
    bridge.handlers["prepare"] = unavailable
    for i in range(7):
        fire("pre_llm_call", **turn(turn_id=f"lost-{i}"))
        fire("on_session_end", **end(turn_id=f"lost-{i}", interrupted=True))
    fire("pre_llm_call", **turn(turn_id="now"))
    before = len(bridge.requests)
    checkpoint(provider)
    assert len(bridge.requests) == before
    assert len(plugin_module("runtime").driver().ledger.pending_settlements()) == 7


def test_a_refused_replay_preserves_the_queued_outcome_and_blocks_compaction(profile, bridge):
    provider = load_provider()
    provider.initialize("sess-1", hermes_home=str(profile))
    bridge.handlers["prepare"] = unavailable
    fire("pre_llm_call", **turn())
    fire("on_session_end", **end(interrupted=True))
    checkpoint(provider)
    driver = plugin_module("runtime").driver()
    bridge.handlers["prepare"] = lambda route, body: (401, {})
    driver.retry_settlements()
    with pytest.raises(plugin_module("bridge").BridgeError):
        checkpoint(provider)
    with sqlite3.connect(driver.ledger.path) as db:
        assert db.execute("SELECT count(*) FROM events WHERE payload IS NOT NULL").fetchone() == (1,)
