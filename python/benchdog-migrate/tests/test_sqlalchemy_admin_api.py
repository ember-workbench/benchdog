"""The admin API for a host with no Django: the function and the WSGI app, on SQLite."""

import json
from collections.abc import Iterator
from io import BytesIO
from pathlib import Path
from typing import Any

import pytest
from test_django_admin_api import check_shape
from test_sqlalchemy_runtime import ANA, App, User, no_sleep

from benchdog_migrate.sqlalchemy import (
    admin_api,
    backfill_runner,
    control,
    install,
    verifier,
    wsgi_app,
)

ID = "alembic_sqlite_normalize_email"
MOUNT = "/benchdog/api/migrate"


def answer_of(method: str, path: str, status: int, kind: str, text: str) -> tuple[int, Any]:
    answer = json.loads(text)
    check_shape(method, path, status, answer)
    if status == 200:
        assert kind == "application/json"
    else:
        assert kind == "application/problem+json"
        assert answer["status"] == status
    return status, answer


def call(
    method: str,
    path: str,
    user: str | None = "ana",
    body: Any = None,
    source: bool = True,
) -> tuple[int, dict[str, Any]]:
    """One request to the function."""
    headers = {}
    if user:
        headers["X-User"] = user
    if method != "GET" and source:
        headers["X-Benchdog-Source"] = "dashboard"
    request = {
        "method": method,
        "path": path,
        "headers": headers,
        "body": None if body is None else json.dumps(body),
    }
    answer = admin_api(request)
    assert set(answer) == {"status", "headers", "body"}
    return answer_of(
        method, path, answer["status"], answer["headers"]["Content-Type"], answer["body"]
    )


def wsgi(
    method: str, path: str, user: str | None = "ana", body: Any = None, prefix: str = ""
) -> tuple[int, dict[str, Any]]:
    """One request to the WSGI app."""
    content = b"" if body is None else json.dumps(body).encode()
    environ: dict[str, Any] = {
        "REQUEST_METHOD": method,
        "PATH_INFO": path,
        "CONTENT_LENGTH": str(len(content)),
        "wsgi.input": BytesIO(content),
    }
    if user:
        environ["HTTP_X_USER"] = user
    if method != "GET":
        environ["HTTP_X_BENCHDOG_SOURCE"] = "dashboard"
    started: list[Any] = []
    chunks = wsgi_app(prefix)(environ, lambda status, headers: started.extend([status, headers]))
    text = b"".join(chunks)
    headers = dict(started[1])
    assert headers["Content-Length"] == str(len(text))
    status = int(started[0].split(" ")[0])
    return answer_of(
        method, path.removeprefix(prefix), status, headers["Content-Type"], text.decode()
    )


def act(action: str, user: str = "ana", **extra: Any) -> tuple[int, dict[str, Any]]:
    body = {"action": action, "reason": "spec", **extra}
    return call("POST", f"/migrations/{ID}/actions", user=user, body=body)


def user_of(request: Any) -> dict[str, str] | None:
    """The user of a request mapping, or of a WSGI environ."""
    headers = {name.lower(): value for name, value in (request.get("headers") or {}).items()}
    name = request.get("HTTP_X_USER") or headers.get("x-user")
    return {"id": name} if name else None


@pytest.fixture
def roles() -> dict[str, str]:
    return {"ana": "editor", "ben": "approver", "vic": "viewer"}


@pytest.fixture(autouse=True)
def app(tmp_path: Path, roles: dict[str, str]) -> Iterator[App]:
    app = App("sqlite", ID, tmp_path)
    app.manifest.data["policy"].update({"shadowReads": True, "minSamples": 4, "shadowRate": 0.25})
    app.runtime.config.authenticate = user_of
    app.runtime.config.role_for = lambda user, environment: roles.get(user["id"])
    install(User, ID)
    app.upgrade("ledger")
    app.sql("INSERT INTO users (email, locale) VALUES ('A@b.c', 'en')")
    app.sql("INSERT INTO users (email, locale) VALUES ('d@e.f', 'en')")
    control(ID).register(ANA)
    try:
        yield app
    finally:
        app.close()


def to_verifying(app: App) -> None:
    """From planned to verifying, with the checks that the next gate needs."""
    app.upgrade("expand")
    app.runtime.heartbeat()
    app.advance(3)
    backfill_runner(ID, sleeper=no_sleep).run()
    app.advance()
    verifier(ID).run()
    app.runtime.ledger.bump(ID, kind="shadow", direction="forward", compared=4, mismatches=0)


def test_it_lists_the_migrations_with_the_gates_of_the_next_phase() -> None:
    status, body = call("GET", "/migrations", user="vic")
    assert status == 200
    first = body["migrations"][0]
    expected = {
        "id": ID,
        "phase": "planned",
        "status": "active",
        "next": "expanded",
        "table": "users",
        "gates": [{"name": "expand_applied", "open": False}],
        "needsApproval": False,
        "pendingRequest": None,
        "backfill": None,
    }
    assert {key: first[key] for key in expected} == expected
    assert call("GET", "/migrations/", user="vic")[0] == 200
    # The method and the path have a loose form.
    loose = {"method": "get", "path": "migrations", "headers": {"x-user": "vic"}}
    assert admin_api(loose)["status"] == 200


def test_it_gives_the_detail_of_one_migration(app: App) -> None:
    status, body = call("GET", f"/migrations/{ID}", user="vic")
    assert status == 200
    assert body["planHash"] == app.manifest.plan_hash
    assert body["auditValid"] is True
    assert body["canRollback"] is True
    assert body["permissions"] == {"operate": False, "approve": False}
    assert body["facts"]["expandApplied"] is False
    assert [event["action"] for event in body["events"]] == ["create"]
    assert (body["behaviour"]["write"], body["behaviour"]["read"]) == ("old", "old")
    assert body["source"] == {"table": "users", "columns": ["email"]}
    assert body["target"] == {"table": "users", "columns": ["email_normalized"]}


def test_it_refuses_a_person_with_no_session_no_role_or_a_role_that_is_too_low() -> None:
    assert call("GET", "/migrations", user=None) == (
        401,
        {"type": "about:blank", "title": "Sign in first", "status": 401, "code": "UNAUTHENTICATED"},
    )
    status, body = call("GET", "/migrations", user="zed")
    assert (status, body["code"]) == (403, "FORBIDDEN")
    assert body["title"] == "This needs the viewer role in production"
    assert act("advance", user="vic")[0] == 403
    assert act("approve", user="ana")[0] == 403


def test_a_write_with_no_source_header_is_not_signed_in() -> None:
    """A form on another site cannot send the header (CSRF)."""
    body = {"action": "advance", "reason": "spec"}
    assert call("POST", f"/migrations/{ID}/actions", body=body, source=False)[0] == 401


def test_the_default_settings_refuse_each_person(app: App) -> None:
    app.runtime.config.role_for = None
    assert call("GET", "/migrations")[0] == 403
    app.runtime.config.authenticate = None
    assert call("GET", "/migrations")[0] == 401


def test_it_gives_the_refusal_of_the_phase_machine_with_the_closed_gates() -> None:
    status, body = act("advance")
    assert status == 409
    assert (body["code"], body["refusal"], body["missing"]) == (
        "REFUSED",
        "gate_failed",
        ["expand_applied"],
    )


def test_it_needs_a_reason_and_a_known_action() -> None:
    status, body = call("POST", f"/migrations/{ID}/actions", body={"action": "advance"})
    assert (status, body["code"]) == (422, "INVALID")
    assert act("explode")[0] == 422
    assert call("POST", f"/migrations/{ID}/actions", body=["advance"])[0] == 422
    request = {
        "method": "POST",
        "path": f"/migrations/{ID}/actions",
        "headers": {"X-User": "ana", "Authorization": "Bearer token"},
        "body": b"{not json",
    }
    assert json.loads(admin_api(request)["body"])["title"] == "The body is not JSON"
    assert call("GET", "/migrations/none")[0] == 404
    assert call("GET", "/nothing")[0] == 404
    assert call("POST", "/migrations")[0] == 404


def test_it_moves_a_migration_and_cuts_over_with_the_approval_of_a_second_person(
    app: App, roles: dict[str, str]
) -> None:
    to_verifying(app)
    assert act("verify")[0] == 200
    status, body = act("advance")
    assert (status, body["phase"]) == (200, "reads_ramping")
    assert act("ramp", percent="half")[0] == 422
    body = act("ramp", percent=100)[1]
    assert (body["readPercent"], body["needsApproval"]) == (100, True)

    # The cut over: ana asks, and ana cannot approve. Ben approves.
    assert act("advance")[1]["refusal"] == "approval_required"
    pending = act("request")[1]["pendingRequest"]
    assert (pending["by"], pending["to"], pending["reason"]) == ("ana", "cut_over", "spec")
    roles["ana"] = "approver"
    assert act("approve", user="ana")[1]["refusal"] == "self_approval"
    status, body = act("approve", user="ben")
    assert (status, body["phase"], body["pendingRequest"]) == (200, "cut_over", None)
    event = body["events"][-1]
    assert (event["action"], event["actorId"], event["approvedBy"]) == ("advance", "ana", "ben")
    assert body["auditValid"] is True
    assert body["permissions"] == {"operate": True, "approve": True}
    body = act("retreat", to="verifying")[1]
    assert (body["phase"], body["readPercent"]) == ("verifying", 0)
    assert len(body["checks"]) == 6
    assert body["jobs"][0]["status"] == "succeeded"
    assert act("pause")[1]["status"] == "paused"
    assert act("resume")[1]["status"] == "active"


def test_it_withdraws_a_request(app: App) -> None:
    to_verifying(app)
    app.advance()
    assert act("approve", user="ben")[1]["refusal"] == "no_request"
    assert act("withdraw")[1]["refusal"] == "no_request"
    act("request")
    assert act("request")[1]["refusal"] == "request_pending"
    assert act("withdraw")[1]["pendingRequest"] is None
    assert app.runtime.ledger.events_valid(ID)


def test_it_rolls_back_a_migration_and_reads_the_direction_of_a_verify(app: App) -> None:
    to_verifying(app)
    assert act("verify", direction="reverse")[0] == 200
    body = act("rollback")[1]
    assert (body["phase"], body["status"]) == ("rolled_back", "active")
    assert app.runtime.ledger.events_valid(ID)


def test_it_starts_the_backfill_on_the_job_system_of_the_host(app: App) -> None:
    status, body = act("backfill")
    assert status == 422
    assert "no job system" in body["title"]
    assert "benchdog-migrate backfill" in body["title"]
    started: list[str] = []
    app.runtime.config.enqueue = started.append
    assert act("backfill")[0] == 200
    assert started == [ID]


class TestTheWsgiApp:
    def test_it_gives_the_same_answers_as_the_function(self) -> None:
        assert wsgi("GET", "/migrations", user="vic") == call("GET", "/migrations", user="vic")
        detail = wsgi("GET", f"/migrations/{ID}")
        assert detail == call("GET", f"/migrations/{ID}")
        assert detail[1]["permissions"] == {"operate": True, "approve": False}
        assert wsgi("GET", "/migrations", user=None)[0] == 401
        assert wsgi("GET", "/nothing")[0] == 404

    def test_it_does_an_action_from_the_body(self) -> None:
        body = {"action": "advance", "reason": "spec"}
        status, answer = wsgi("POST", f"/migrations/{ID}/actions", body=body)
        assert (status, answer["refusal"]) == (409, "gate_failed")
        status, answer = wsgi("POST", f"/migrations/{ID}/actions", body={"action": "pause"})
        assert (status, answer["code"]) == (422, "INVALID")
        body = {"action": "pause", "reason": "spec"}
        status, answer = wsgi("POST", f"/migrations/{ID}/actions", body=body)
        assert (status, answer["status"]) == (200, "paused")

    def test_it_removes_the_mount_path_when_the_host_does_not(self) -> None:
        assert wsgi("GET", f"{MOUNT}/migrations", prefix=MOUNT)[0] == 200
        assert wsgi("GET", f"{MOUNT}/migrations/{ID}", prefix=MOUNT)[1]["id"] == ID
        assert wsgi("GET", "/migrations", prefix=MOUNT)[0] == 200
