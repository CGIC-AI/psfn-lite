"""Check that compaction can leave delivery to the profile's durable ledger."""

from .bridge import BridgeError
from .ledger import STANDING


def _text(value) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _can_prepare(body, host, install) -> bool:
    return (isinstance(body, dict) and body.get("hostInstance") == host
            and body.get("hermesInstallId") == install and _text(body.get("sessionId"))
            and _text(body.get("idempotencyKey")) and isinstance(body.get("message"), str))


def _can_settle(body, host, turn_id) -> bool:
    if not isinstance(body, dict) or body.get("hostInstance") != host or body.get("turnId") != turn_id:
        return False
    outcome = body.get("outcome")
    if not isinstance(outcome, dict):
        return False
    if outcome.get("kind") == "completed":
        return _text(outcome.get("reply"))
    if outcome.get("kind") == "failed":
        error = outcome.get("error")
        return isinstance(error, dict) and _text(error.get("code")) and _text(error.get("message"))
    return outcome.get("kind") == "interrupted"


def _recoverable(row, install) -> bool:
    payload, host, turn_id = row["payload"], row["host_instance"], row["turn_id"]
    if row["scope"] != STANDING or not _text(host) or not isinstance(payload, dict):
        return False
    if turn_id is not None and not _text(turn_id):
        return False
    if row["kind"] == "turn":
        return (_can_prepare(payload.get("prepare"), host, install)
                and type(payload.get("pid")) is int and payload["pid"] > 0 and _text(payload.get("hermesTurn")))
    return (row["kind"] == "settle" and _can_settle(payload.get("settle"), host, turn_id)
            and (turn_id is not None or _can_prepare(payload.get("prepare"), host, install)))


def local_checkpoint(rows, active, install) -> int:
    """Check committed records, including the running turn. Never send queued chat text to the summarizer."""
    pending = 0
    missing = set(active)
    for row in rows:
        if row["kind"] in ("prepare_refused", "settle_refused"):
            raise BridgeError("Lite refused a turn in this session. Review the ledger before compaction.", kind="refused")
        if not _recoverable(row, install):
            raise BridgeError("Lite turn has no recoverable local record", kind="undelivered")
        sequence = row["sequence"]
        if sequence in missing:
            if row["kind"] != "turn" or row["payload"]["prepare"] != active[sequence]:
                raise BridgeError("Lite turn does not match its local record", kind="undelivered")
            missing.remove(sequence)
        if row["kind"] == "settle" or row["turn_id"] is None:
            pending += 1
    if missing:
        raise BridgeError("Open Lite turn is missing from the local ledger", kind="undelivered")
    return pending
