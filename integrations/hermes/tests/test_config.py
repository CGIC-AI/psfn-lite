"""The profile configuration is strict: every field required, nothing unknown, no secret in the file."""

import pytest

from psfn_lite.config import Config, ConfigError

VALID = {
    "bridge_url": "http://127.0.0.1:7412/lifecycle/v1",
    "credential_env": "PSFN_LITE_TOKEN",
    "mcp_server": "psfn_lite",
    "senders": [{"platform": "cli", "sender_id": ""}],
    "timeout_seconds": 30,
    "max_context_chars": 9000,
    "automata": None,
    "garden": None,
}


def test_a_complete_config_parses():
    config = Config.parse(VALID)
    assert config.binds("cli", "") and not config.binds("telegram", "")
    assert config.tool_prefix == "mcp__psfn_lite__"


@pytest.mark.parametrize(
    "change, message",
    [
        ({"extra": 1}, "unknown fields: extra"),
        ({"bridge_url": "http://127.0.0.1:7412/mcp"}, "bridge_url"),
        ({"credential_env": "not a name"}, "credential_env"),
        ({"senders": []}, "senders"),
        ({"senders": [{"platform": "cron", "sender_id": ""}]}, "interactive"),
        ({"timeout_seconds": 0}, "timeout_seconds"),
        ({"automata": {}}, "automata is missing required fields: claim_limit"),
        ({"automata": {"claim_limit": 9}}, "claim_limit"),
        ({"automata": {"claim_limit": 2, "max_iterations": 250}}, "automata has unknown fields: max_iterations"),
        ({"garden": {}}, "garden is missing required fields: url, credential_env, timeout_seconds"),
        ({"garden": {"url": "http://127.0.0.1:7414/api", "credential_env": "PSFN_LITE_GARDEN_TOKEN", "timeout_seconds": 30}}, "garden.url"),
        ({"garden": {"url": "http://127.0.0.1:7414", "credential_env": "PSFN_LITE_TOKEN", "timeout_seconds": 30}}, "not the bridge credential"),
        ({"garden": {"url": "http://127.0.0.1:7414", "credential_env": "PSFN_LITE_GARDEN_TOKEN", "timeout_seconds": 0}}, "garden.timeout_seconds"),
        ({"free_time": {}}, "free_time is missing required fields: poll_interval_seconds, max_iterations"),
        ({"free_time": {"poll_interval_seconds": 0, "max_iterations": 10}}, "free_time.poll_interval_seconds"),
        ({"free_time": {"poll_interval_seconds": 2, "max_iterations": 0}}, "free_time.max_iterations"),
        ({"free_time": {"poll_interval_seconds": 2, "max_iterations": 10, "extra": 1}}, "free_time has unknown fields: extra"),
    ],
)
def test_a_malformed_config_is_refused_by_field(change, message):
    with pytest.raises(ConfigError, match=message):
        Config.parse({**VALID, **change})


def test_hosted_automata_are_off_unless_configured():
    assert Config.parse(VALID).automata is None
    assert Config.parse({**VALID, "automata": {"claim_limit": 2}}).automata.claim_limit == 2
    values = dict(VALID)
    del values["automata"]
    with pytest.raises(ConfigError, match="missing required fields: automata"):
        Config.parse(values)


def test_the_garden_is_off_unless_configured(monkeypatch):
    assert Config.parse(VALID).garden is None
    garden = Config.parse({**VALID, "garden": {"url": "http://127.0.0.1:7414/", "credential_env": "PSFN_LITE_GARDEN_TOKEN", "timeout_seconds": 20}}).garden
    assert (garden.url, garden.credential_env, garden.timeout_seconds) == ("http://127.0.0.1:7414", "PSFN_LITE_GARDEN_TOKEN", 20.0)
    monkeypatch.setenv("PSFN_LITE_GARDEN_TOKEN", "g" * 40)
    assert garden.credential() == "g" * 40


def test_hosted_free_time_is_off_unless_configured():
    assert Config.parse(VALID).free_time is None
    assert Config.parse({**VALID, "free_time": None}).free_time is None
    ft = Config.parse({**VALID, "free_time": {"poll_interval_seconds": 2.5, "max_iterations": 25}}).free_time
    assert (ft.poll_interval_seconds, ft.max_iterations) == (2.5, 25)


def test_a_missing_field_is_named():
    values = dict(VALID)
    del values["max_context_chars"]
    with pytest.raises(ConfigError, match="missing required fields: max_context_chars"):
        Config.parse(values)


def test_the_credential_comes_only_from_the_named_variable(monkeypatch):
    config = Config.parse(VALID)
    monkeypatch.delenv("PSFN_LITE_TOKEN", raising=False)
    with pytest.raises(ConfigError, match="PSFN_LITE_TOKEN"):
        config.credential()
    monkeypatch.setenv("PSFN_LITE_TOKEN", "short")
    with pytest.raises(ConfigError) as refused:
        config.credential()
    assert "short" not in str(refused.value)
    monkeypatch.setenv("PSFN_LITE_TOKEN", "z" * 40)
    assert config.credential() == "z" * 40
