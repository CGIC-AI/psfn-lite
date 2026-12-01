"""Published hosted room events, durable retry and isolated request scope."""
import json
import os
import subprocess
import sys
from types import SimpleNamespace

import pytest

from conftest import CREDENTIAL, CREDENTIAL_ENV, INSTALL_ID, write_profile
from psfn_lite.bridge import BridgeClient, BridgeError
from psfn_lite.ledger import Ledger
from psfn_lite.room_events import BINDINGS_FILE, context_for_session, import_page

pytest.importorskip("persistence_assembly", reason="requires Hermes hosted-room reader")
HostedRoomAuthorityRPC = pytest.importorskip("gateway.session_hosted_rpc").HostedRoomAuthorityRPC
from persistence import ProfileScope
from persistence.gateway.hosted_rooms import HostedOwnerClaim
from persistence_assembly import open_persistence, open_persistence_reader


def test_room_events_retry_and_session_scoping(tmp_path, bridge):
    profile, member, room = "example", "writer", "selected-room"
    home = tmp_path.resolve() / "profiles" / profile
    home.mkdir(parents=True)
    (home / BINDINGS_FILE).write_text(json.dumps({"profile": profile, "rooms": [{"room_id": room, "member_id": member}]}))
    owner = "room-owner"
    gateway = "install:" + INSTALL_ID
    local = {"kind": "local", "profile": profile}
    with open_persistence(ProfileScope(home, profile)) as writer:
        epoch = writer.runtime.begin_epoch(instance_id="one")
        selected = writer.hosted_rooms.create_room(placement="profile", room_id=room, name="A room",
                members=[{"member_id": member, "profile": profile, "target": local}],
                authority_gateway_id=gateway, owner=HostedOwnerClaim(epoch, owner, None))
        def post(event, kind, actor_kind, who, text):
            return writer.hosted_rooms.append_event(placement="profile", room_id=room, event_id=event, kind=kind,
                actor={"kind": actor_kind, "id": who}, payload={"text": text, "thread_id": "thread"},
                authority_gateway_id=gateway, authority_epoch=selected["authority_epoch"])
        post("old", "message.user", "user", owner, "outside the initial tail")
        first = post("accepted", "message.user", "user", "another-person", "Hello from the other person.")
        second = post("retry", "message.member", "member", member, "Only the public reply.")
    client = BridgeClient(bridge.url, CREDENTIAL, 1)
    def ledger():
        return Ledger(home, bridge_url=bridge.url)
    def page(store, tail=0):
        return import_page(home, store, room, (member, profile), client, ledger(), INSTALL_ID, 10, tail)
    def fail_second(_route, body):
        if body["eventId"] == "retry":
            return 503, {}
        return 200, {"kind": "recorded"}
    bridge.handlers["room-events/record"] = fail_second
    with open_persistence_reader(home / "state.db") as store:
        with pytest.raises(BridgeError):
            page(store, tail=2)
        bridge.handlers["room-events/record"] = lambda _route, _body: (200, {"kind": "replayed"})
        assert page(store)["sequence"] == second["seq"]
        assert page(store)["accepted"] == 0
        bodies = bridge.bodies("room-events/record")
        assert [body["eventId"] for body in bodies] == ["accepted", "retry", "retry"]
        assert bodies[0] == {"hermesInstallId": INSTALL_ID, "roomId": room, "eventId": "accepted",
                            "sequence": first["seq"], "createdAtMs": int(first["created_at"]*1000),
                            "kind": "message.user", "actorId": "another-person", "text": "Hello from the other person."}
        assert all("attachments" not in body for body in bodies)
    # Use Hermes's actual canonical session derivation, including the owner principal.
    rpc = HostedRoomAuthorityRPC(SimpleNamespace(profile_id=str(home)), None, room_id=room, member_id=member,
                                  profile=profile, principal=SimpleNamespace(subject=owner), authorize=None)
    bridge.handlers["room-events/context"] = lambda _route, _body: (200, {"events": [bodies[0]]})
    assert context_for_session(home, "local-other", INSTALL_ID, client, 1000) is None
    assert not bridge.bodies("room-events/context")
    context = context_for_session(home, rpc.ref.session_id, INSTALL_ID, client, 1000)
    assert bodies[0]["text"] in context and bodies[0]["actorId"] in context
    assert bridge.bodies("room-events/context") == [{"hermesInstallId": INSTALL_ID, "roomId": room}]

    # Service execution binds the selected profile's credential, even when no
    # credential was exported into its initial environment.
    write_profile(home, bridge_url=bridge.url)
    (tmp_path / "install_id").write_text(INSTALL_ID)
    (home / ".env").write_text(f"{CREDENTIAL_ENV}={CREDENTIAL}\n")
    env = {**os.environ, "HERMES_HOME": str(home), "PYTHONPATH": str(home / "plugins")}
    env.pop(CREDENTIAL_ENV, None)
    output = subprocess.run([sys.executable, "-m", "psfn_lite.room_events", "--limit", "2"],
                            env=env, capture_output=True, text=True, timeout=30, check=True)
    assert json.loads(output.stdout) == {"roomId": room, "sequence": second["seq"],
                                         "latestSequence": second["seq"], "accepted": 0}
