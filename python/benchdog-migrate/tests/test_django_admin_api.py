"""The admin API and the guard of the reads, on PostgreSQL."""

import json
from collections.abc import Iterator
from typing import Any

import pytest
from conftest import GOLDEN, URL
from django.test import Client
from jsonschema import Draft202012Validator
from test_django_runtime import (
    ANA,
    EMAIL,
    EMAIL_EXPAND,
    manifest,
    migrate,
    no_sleep,
    reset_schema,
    start,
)

from benchdog_migrate.django import (
    Manifest,
    Runtime,
    backfill_runner,
    control,
    read,
    reset_runtime,
    verifier,
)

pytestmark = pytest.mark.skipif(not URL, reason="BENCHDOG_TEST_POSTGRES_URL is not set")

BASE = "/benchdog/api/migrate"
SCHEMA_FILE = GOLDEN.parents[2] / "schema" / "migrate" / "admin.schema.json"
DEFS = json.loads(SCHEMA_FILE.read_text(encoding="utf-8"))["$defs"]


def check_shape(method: str, path: str, status: int, body: Any) -> None:
    """Each answer must match spec/schema/migrate/admin.schema.json."""
    if status == 409:
        name = "refusal"
    elif status != 200:
        return
    elif method == "GET" and path.rstrip("/") == "/migrations":
        name = "list"
    else:
        name = "detail"
    validator = Draft202012Validator({"$ref": f"#/$defs/{name}", "$defs": DEFS})
    assert [error.message for error in validator.iter_errors(body)] == []


def call(
    method: str,
    path: str,
    user: str | None = "ana",
    body: Any = None,
    source: bool = True,
) -> tuple[int, dict[str, Any]]:
    headers = {}
    if user:
        headers["X-User"] = user
    if method == "GET":
        response = Client().get(BASE + path, headers=headers)
    else:
        if source:
            headers["X-Benchdog-Source"] = "dashboard"
        data = "" if body is None else json.dumps(body)
        response = Client().post(
            BASE + path, data=data, content_type="application/json", headers=headers
        )
    answer: dict[str, Any] = json.loads(response.content)
    check_shape(method, path, response.status_code, answer)
    if response.status_code == 200:
        assert response["content-type"] == "application/json"
    else:
        assert response["content-type"] == "application/problem+json"
        assert answer["status"] == response.status_code
    return response.status_code, answer


def act(action: str, user: str = "ana", **extra: Any) -> tuple[int, dict[str, Any]]:
    body = {"action": action, "reason": "spec", **extra}
    return call("POST", f"/migrations/{EMAIL}/actions", user=user, body=body)


@pytest.fixture
def roles() -> dict[str, str]:
    return {"ana": "editor", "ben": "approver", "vic": "viewer"}


@pytest.fixture
def plan() -> Manifest:
    return manifest(EMAIL, policy={"shadowReads": True, "minSamples": 4, "shadowRate": 0.25})


@pytest.fixture(autouse=True)
def runtime(plan: Manifest, roles: dict[str, str]) -> Iterator[Runtime]:
    reset_schema()
    migrate("accounts", "0003_user_locale")
    migrate("benchdog_migrate")
    runtime = start(plan, {"seconds": 0})
    runtime.config.authenticate = lambda request: (
        {"id": request.headers["X-User"]} if "X-User" in request.headers else None
    )
    runtime.config.role_for = lambda user, environment: roles.get(user["id"])
    runtime.db.exec(
        "INSERT INTO accounts_user (email, locale) VALUES ('A@b.c', 'en'), ('d@e.f', 'en')"
    )
    control(EMAIL).register(ANA)
    yield runtime
    reset_runtime()


def to_verifying(runtime: Runtime) -> None:
    """From planned to verifying, with the checks that the next gate needs."""
    steps = control(EMAIL)
    migrate("accounts", EMAIL_EXPAND)
    runtime.heartbeat()
    for _ in range(3):
        steps.advance(ANA)
    backfill_runner(EMAIL, sleeper=no_sleep).run()
    steps.advance(ANA)
    verifier(EMAIL).run()
    runtime.ledger.bump(EMAIL, kind="shadow", direction="forward", compared=4, mismatches=0)


def bump(runtime: Runtime, compared: int, mismatches: int) -> None:
    runtime.ledger.bump(
        EMAIL, kind="shadow", direction="forward", compared=compared, mismatches=mismatches
    )


def test_it_lists_the_migrations_with_the_gates_of_the_next_phase() -> None:
    status, body = call("GET", "/migrations", user="vic")
    assert status == 200
    first = body["migrations"][0]
    expected = {
        "id": EMAIL,
        "phase": "planned",
        "status": "active",
        "next": "expanded",
        "table": "accounts_user",
        "gates": [{"name": "expand_applied", "open": False}],
        "needsApproval": False,
        "pendingRequest": None,
        "backfill": None,
    }
    assert {key: first[key] for key in expected} == expected
    assert call("GET", "/migrations/", user="vic")[0] == 200


def test_it_gives_the_detail_of_one_migration(plan: Manifest) -> None:
    status, body = call("GET", f"/migrations/{EMAIL}", user="vic")
    assert status == 200
    assert body["planHash"] == plan.plan_hash
    assert body["auditValid"] is True
    assert body["canRollback"] is True
    assert body["permissions"] == {"operate": False, "approve": False}
    assert body["facts"]["expandApplied"] is False
    assert [event["action"] for event in body["events"]] == ["create"]
    assert (body["behaviour"]["write"], body["behaviour"]["read"]) == ("old", "old")
    assert body["source"] == {"table": "accounts_user", "columns": ["email"]}
    assert body["target"] == {"table": "accounts_user", "columns": ["email_normalized"]}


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
    assert call("POST", f"/migrations/{EMAIL}/actions", body=body, source=False)[0] == 401


def test_the_default_settings_refuse_each_person(runtime: Runtime) -> None:
    runtime.config.role_for = None
    assert call("GET", "/migrations")[0] == 403
    runtime.config.authenticate = None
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
    status, body = call("POST", f"/migrations/{EMAIL}/actions", body={"action": "advance"})
    assert (status, body["code"]) == (422, "INVALID")
    assert act("explode")[0] == 422
    assert call("POST", f"/migrations/{EMAIL}/actions", body=["advance"])[0] == 422
    assert call("GET", "/migrations/none")[0] == 404
    assert call("GET", "/nothing")[0] == 404
    assert call("POST", "/migrations")[0] == 404


def test_it_moves_a_migration_and_cuts_over_with_the_approval_of_a_second_person(
    runtime: Runtime, roles: dict[str, str]
) -> None:
    to_verifying(runtime)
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


def test_it_withdraws_a_request_and_a_request_does_not_stay_after_a_phase_change(
    runtime: Runtime,
) -> None:
    steps = control(EMAIL)
    to_verifying(runtime)
    steps.advance(ANA)
    assert act("approve", user="ben")[1]["refusal"] == "no_request"
    assert act("withdraw")[1]["refusal"] == "no_request"
    act("request")
    assert act("request")[1]["refusal"] == "request_pending"
    assert act("withdraw")[1]["pendingRequest"] is None
    act("request")
    steps.retreat("verifying", ANA)
    assert steps.pending_request() is None
    assert act("request")[1]["refusal"] == "no_approval_needed"
    assert runtime.ledger.events_valid(EMAIL)


def test_it_starts_the_backfill_on_the_job_system_of_the_host(runtime: Runtime) -> None:
    status, body = act("backfill")
    assert status == 422
    assert "no job system" in body["title"]
    started: list[str] = []
    runtime.config.enqueue = started.append
    assert act("backfill")[0] == 200
    assert started == [EMAIL]


class TestTheGuardOfTheReads:
    @pytest.fixture(autouse=True)
    def ramping(self, runtime: Runtime) -> None:
        to_verifying(runtime)
        control(EMAIL).advance(ANA)
        control(EMAIL).ramp(50, ANA)

    def test_it_moves_the_reads_back_when_the_shadow_mismatch_rate_is_over_the_budget(
        self, runtime: Runtime
    ) -> None:
        # The counters of the verifying phase do not count in this phase.
        assert control(EMAIL).facts()["shadow"] == {"compared": 0, "mismatches": 0}
        bump(runtime, 3, 3)
        assert control(EMAIL).guard_reads() is None
        bump(runtime, 5, 0)
        runtime.heartbeat()
        row = runtime.ledger.find(EMAIL)
        assert row is not None
        assert (row["phase"], row["read_percent"]) == ("verifying", 0)
        event = runtime.ledger.events(EMAIL)[-1]
        assert (event["action"], event["actor_kind"], event["reason"]) == (
            "retreat",
            "automation",
            "read guard: shadow mismatch rate 0.375",
        )

    def test_it_does_not_move_the_reads_when_the_rate_is_in_the_budget(
        self, runtime: Runtime
    ) -> None:
        bump(runtime, 8, 2)
        assert control(EMAIL).guard_reads() is None
        row = runtime.ledger.find(EMAIL)
        assert row is not None and row["phase"] == "reads_ramping"

    def test_it_moves_the_reads_back_on_harm_from_the_observe_guard_also_after_the_cut_over(
        self, runtime: Runtime
    ) -> None:
        steps = control(EMAIL)
        steps.ramp(100, ANA)
        steps.advance(ANA, approval="ben")
        assert steps.guard_reads() is None
        runtime.config.signals = lambda _: {"observeGuard": "harm"}
        moved = steps.guard_reads()
        assert moved is not None and moved["phase"] == "verifying"


def test_it_gives_each_batch_of_shadow_reads_to_the_on_shadow_setting(runtime: Runtime) -> None:
    seen: list[tuple[str, int, int]] = []
    runtime.config.on_shadow = lambda id, compared, mismatches: seen.append(
        (id, compared, mismatches)
    )
    to_verifying(runtime)
    for _ in range(2):
        assert read(EMAIL, old=lambda: "a", new=lambda: "b") == "a"
    runtime.flush_shadow()
    assert seen == [(EMAIL, 2, 2)]


def test_the_database_gives_the_load_signal(runtime: Runtime, plan: Manifest) -> None:
    load = runtime.signals(plan)["load"]
    assert 0 < load <= 1
