from typing import Annotated, Any

import pytest
from benchdog_authz import Principal, Resource, create_authz, memory_engine
from benchdog_authz.host_contract import AUTHZ_HOST_POLICY
from contract_app import make_app
from fastapi import Depends, FastAPI, Request
from fastapi.testclient import TestClient

from benchdog_fastapi import principal, require_can, setup_authz

client = TestClient(make_app())


def call(
    method: str, path: str, user: str | None = None, *, freeze: bool = False
) -> tuple[int, Any]:
    headers = {"authorization": f"Bearer {user}"} if user else {}
    if freeze:
        headers["x-freeze"] = "1"
    response = client.request(method, path, headers=headers)
    return response.status_code, response.json()


def test_401_with_no_principal() -> None:
    assert call("GET", "/me") == (401, {"error": "unauthenticated"})
    assert call("GET", "/invoices/i1")[0] == 401
    assert call("GET", "/invoices/i1", "nobody")[0] == 401
    assert call("GET", "/invoices")[0] == 401


def test_the_principal_on_the_request() -> None:
    assert call("GET", "/me", "val") == (200, {"id": "val"})


def test_a_role_and_a_rule_allow() -> None:
    assert call("GET", "/invoices/i3", "val") == (200, {"id": "i3", "by": "val"})
    assert call("GET", "/invoices/i2", "olga") == (200, {"id": "i2", "by": "olga"})


def test_403_with_the_reason_and_the_rule() -> None:
    assert call("GET", "/invoices/i3", "olga") == (
        403,
        {"error": "forbidden", "reason": "NO_MATCH"},
    )
    assert call("POST", "/invoices/i1/approve", "amy") == (
        403,
        {"error": "forbidden", "reason": "DENY", "policy": "rule:mfa-for-approve"},
    )
    assert call("POST", "/invoices/i1/approve", "mia") == (200, {"id": "i1", "by": "mia"})


def test_a_failed_check_denies() -> None:
    assert call("GET", "/invoices/i1", "broken") == (
        403,
        {"error": "forbidden", "reason": "ERROR"},
    )


def test_scope() -> None:
    assert call("GET", "/invoices", "val") == (200, {"ids": ["i1", "i2", "i3"]})
    assert call("GET", "/invoices", "olga") == (200, {"ids": ["i2"]})


def test_the_context_of_the_request_goes_to_the_check_and_to_the_scope() -> None:
    assert call("GET", "/invoices/i1", "val", freeze=True) == (
        403,
        {"error": "forbidden", "reason": "DENY", "policy": "rule:freeze"},
    )
    assert call("GET", "/invoices", "val", freeze=True) == (200, {"ids": []})


VAL: Principal = {"id": "val", "kind": "user", "roles": ["viewer"], "attributes": {}}


def test_an_async_principal_an_async_resource_and_the_decision() -> None:
    app = FastAPI()

    async def who(request: Request) -> Principal | None:
        return VAL if request.headers.get("authorization") else None

    async def invoice(id: str) -> Resource:
        return {"kind": "invoice", "id": id, "attributes": {}}

    setup_authz(
        app,
        create_authz(memory_engine(AUTHZ_HOST_POLICY)),
        principal=who,
        context=lambda request: {"path": request.url.path},
    )

    @app.get("/invoices/{id}")
    def show(
        decision: Annotated[Any, Depends(require_can("read", invoice))],
        p: Annotated[Principal | None, Depends(principal)],
    ) -> dict[str, Any]:
        return {"decision": decision, "by": p["id"] if p else None}

    test = TestClient(app)
    response = test.get("/invoices/i1", headers={"authorization": "yes"})
    assert response.json() == {
        "decision": {"allow": True, "reason": "ALLOW", "policy": "role:viewer"},
        "by": "val",
    }
    assert test.get("/invoices/i1").status_code == 401


def test_a_dependency_with_no_setup_raises() -> None:
    app = FastAPI()

    @app.get("/me")
    def me(p: Annotated[Principal | None, Depends(principal)]) -> dict[str, str]:
        return {}

    with pytest.raises(RuntimeError, match="setup_authz"):
        TestClient(app).get("/me")
