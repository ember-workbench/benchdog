import json
from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any

import pytest
from benchdog_authz import Principal, Resource
from benchdog_authz.host_contract import authz_host_fixture
from celery import Celery
from celery.contrib.testing.worker import start_worker

from benchdog_celery import (
    HEADER,
    AuthzDenied,
    PrincipalTask,
    acting_as,
    add_principal_header,
    clear_principal,
    connect_signals,
    current_principal,
    principal_from_request,
    require_can,
    restore_principal,
)

F = authz_host_fixture()
VAL: Principal = {"id": "val", "kind": "user", "roles": ["viewer"], "attributes": {}}
MIA: Principal = {
    "id": "mia",
    "kind": "user",
    "tenant": "acme",
    "roles": ["approver"],
    "permissions": ["invoice.read"],
    "attributes": {"amr": ["mfa"]},
}


def user(id: str) -> Principal:
    found = F.principal(f"Bearer {id}")
    assert found is not None
    return found


def invoice(id: str) -> Resource:
    return F.invoice(id)


def test_the_publish_handler_adds_the_current_principal() -> None:
    headers: dict[str, Any] = {"id": "t1"}
    add_principal_header(headers=headers)
    assert HEADER not in headers
    with acting_as(MIA):
        add_principal_header(headers=headers, body=(), exchange="")
        add_principal_header(headers=None)
    assert json.loads(headers[HEADER]) == MIA
    with acting_as(VAL):
        add_principal_header(headers=headers)
    assert json.loads(headers[HEADER]) == MIA


def test_the_prerun_handler_restores_the_principal_and_postrun_clears_it() -> None:
    headers: dict[str, Any] = {}
    with acting_as(MIA):
        add_principal_header(headers=headers)
    task = SimpleNamespace(request=SimpleNamespace(**headers))
    assert current_principal() is None
    restore_principal(task_id="t1", task=task)
    assert current_principal() == MIA
    clear_principal(task_id="t1")
    assert current_principal() is None
    restore_principal(task_id=None, task=task)
    clear_principal(task_id="t2")
    assert current_principal() is None


def test_principal_from_request_reads_the_attribute_or_the_headers() -> None:
    text = json.dumps(VAL)
    assert principal_from_request(SimpleNamespace(benchdog_principal=text)) == VAL
    assert principal_from_request(SimpleNamespace(headers={HEADER: text})) == VAL
    assert principal_from_request(SimpleNamespace(headers={HEADER: VAL})) == VAL
    assert principal_from_request(SimpleNamespace(headers=None)) is None
    for bad in ["{", "[]", json.dumps({"id": 1}), json.dumps({**VAL, "kind": "robot"})]:
        assert principal_from_request(SimpleNamespace(headers={HEADER: bad})) is None
    no_roles = {"id": "x", "kind": "user", "attributes": {}}
    assert principal_from_request(SimpleNamespace(headers={HEADER: no_roles})) is None


def test_require_can() -> None:
    with pytest.raises(AuthzDenied) as no_principal:
        require_can(F.authz, "read", invoice("i1"))
    assert no_principal.value.outcome.status == 401
    with acting_as(user("val")):
        assert require_can(F.authz, "read", invoice("i3"))["allow"]
    with acting_as(user("amy")), pytest.raises(AuthzDenied, match="DENY") as denied:
        require_can(F.authz, "approve", invoice("i1"))
    assert denied.value.outcome.status == 403
    with acting_as(user("broken")), pytest.raises(AuthzDenied, match="ERROR"):
        require_can(F.authz, "read", invoice("i1"))


def make_app() -> Celery:
    app = Celery("benchdog-celery-tests", broker="memory://", backend="cache+memory://")
    app.conf.task_always_eager = True
    return app


def test_a_principal_task_in_the_eager_mode() -> None:
    app = make_app()

    @app.task(base=PrincipalTask)
    def approve(id: str) -> int:
        try:
            require_can(F.authz, "approve", invoice(id))
        except AuthzDenied as e:
            return e.outcome.status
        return 200

    assert approve.delay("i1").get() == 401
    with acting_as(user("amy")):
        assert approve.delay("i1").get() == 403
    with acting_as(user("mia")):
        assert approve.apply_async(("i1",), headers={"other": "x"}).get() == 200
        assert current_principal() == user("mia")
    assert current_principal() is None


@pytest.fixture
def worker_app() -> Iterator[Celery]:
    connect_signals()
    connect_signals()
    app = make_app()
    app.conf.task_always_eager = False
    yield app


def test_a_worker_gets_the_principal_from_the_signal_handlers(worker_app: Celery) -> None:
    @worker_app.task
    def who() -> dict[str, Any]:
        found = current_principal()
        try:
            require_can(F.authz, "approve", invoice("i1"))
            status = 200
        except AuthzDenied as e:
            status = e.outcome.status
        return {"id": found["id"] if found else None, "status": status}

    with start_worker(worker_app, pool="solo", perform_ping_check=False):
        assert who.delay().get(timeout=10) == {"id": None, "status": 401}
        with acting_as(user("amy")):
            assert who.delay().get(timeout=10) == {"id": "amy", "status": 403}
        with acting_as(MIA):
            assert who.delay().get(timeout=10) == {"id": "mia", "status": 200}


def test_principal_from_request_checks_the_shape_of_each_field() -> None:
    def read(value: dict[str, Any]) -> Principal | None:
        return principal_from_request(SimpleNamespace(headers={HEADER: value}))

    assert read({**VAL, "attributes": []}) is None
    assert read({**VAL, "roles": "viewer"}) is None
    assert read({**VAL, "roles": ["viewer", 1, None]}) == VAL
    assert read({**VAL, "tenant": 5}) == VAL
    assert read({**VAL, "tenant": "acme"}) == {**VAL, "tenant": "acme"}
    assert read({**VAL, "permissions": "invoice.read"}) == VAL
    assert read({**VAL, "permissions": ["invoice.read", 2]}) == {
        **VAL,
        "permissions": ["invoice.read"],
    }
