"""Guardrails in the light Garden dashboard proxy (psfn_lite/dashboard/plugin_api.py)."""

import io
import json
import urllib.request

from psfn_lite.config import Garden
from psfn_lite.dashboard import plugin_api


class _FakeResponse:
    def __init__(self, body: bytes, status: int = 200):
        self._buf = io.BytesIO(body)
        self.status = status

    def read(self, size: int = -1) -> bytes:
        return self._buf.read(size)

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False


def test_read_bounded_accepts_payload_at_limit_and_refuses_larger():
    assert plugin_api._read_bounded(io.BytesIO(b"abcd"), limit=4) == b"abcd"
    assert plugin_api._read_bounded(io.BytesIO(b"abcde"), limit=4) is None


def test_forward_refuses_oversized_response_with_502(monkeypatch):
    monkeypatch.setattr(plugin_api, "MAX_RESPONSE_BYTES", 64)
    monkeypatch.setattr(urllib.request, "urlopen", lambda _req, timeout: _FakeResponse(b"x" * 65, status=200))
    garden = Garden(url="http://127.0.0.1:7414", credential_env="PSFN_LITE_GARDEN_TOKEN", timeout_seconds=10.0)

    response = plugin_api._forward("GET", "api/admin/sessions/test", [], b"", garden, "g" * 40)

    assert response.status_code == 502
    assert "proxy limit" in json.loads(response.body)["error"]
