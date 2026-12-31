"""The routes of the authz host contract (``authzHostContract`` in ``packages/authz-tests``)."""

from typing import Annotated

from benchdog_authz import Decision, Principal, QueryPlan, Resource
from benchdog_authz.host_contract import authz_host_fixture
from fastapi import Depends, FastAPI, Request

from benchdog_fastapi import require_can, require_principal, scope, setup_authz


def make_app() -> FastAPI:
    f = authz_host_fixture()
    app = FastAPI()

    def principal(request: Request) -> Principal | None:
        return f.principal(request.headers.get("authorization"))

    setup_authz(
        app,
        f.authz,
        principal=principal,
        context=lambda request: f.context(request.headers.get("x-freeze")),
    )

    def invoice(id: str) -> Resource:
        return f.invoice(id)

    Me = Annotated[Principal, Depends(require_principal)]

    @app.get("/me")
    def me(p: Me) -> dict[str, str]:
        return {"id": p["id"]}

    @app.get("/invoices")
    def invoices(
        plan: Annotated[QueryPlan, Depends(scope("read", "invoice"))],
    ) -> dict[str, list[str]]:
        return {"ids": f.list(plan)}

    @app.get("/invoices/{id}")
    def show(
        id: str, p: Me, _: Annotated[Decision, Depends(require_can("read", invoice))]
    ) -> dict[str, str]:
        return {"id": id, "by": p["id"]}

    @app.post("/invoices/{id}/approve")
    def approve(
        id: str, p: Me, _: Annotated[Decision, Depends(require_can("approve", invoice))]
    ) -> dict[str, str]:
        return {"id": id, "by": p["id"]}

    return app
