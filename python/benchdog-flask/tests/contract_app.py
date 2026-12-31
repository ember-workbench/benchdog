"""The routes of the authz host contract (``authzHostContract`` in ``packages/authz-tests``)."""

from benchdog_authz import Principal, Resource
from benchdog_authz.host_contract import authz_host_fixture
from flask import Flask, jsonify, request
from flask.typing import ResponseReturnValue

from benchdog_flask import FlaskAuthz, authz_required, principal_of, principal_required, scope


def make_app() -> Flask:
    f = authz_host_fixture()
    app = Flask(__name__)
    FlaskAuthz(
        app,
        f.authz,
        principal=lambda: f.principal(request.headers.get("Authorization")),
        context=lambda: f.context(request.headers.get("x-freeze")),
    )

    def by() -> str:
        principal: Principal | None = principal_of()
        if principal is None:
            raise ValueError("The view has no principal.")
        return principal["id"]

    def invoice(id: str) -> Resource:
        return f.invoice(id)

    @app.get("/me")
    @principal_required
    def me() -> ResponseReturnValue:
        return jsonify({"id": by()})

    @app.get("/invoices")
    @principal_required
    def invoices() -> ResponseReturnValue:
        return jsonify({"ids": f.list(scope("read", "invoice"))})

    @app.get("/invoices/<id>")
    @authz_required("read", invoice)
    def show(id: str) -> ResponseReturnValue:
        return jsonify({"id": id, "by": by()})

    @app.post("/invoices/<id>/approve")
    @authz_required("approve", invoice)
    def approve(id: str) -> ResponseReturnValue:
        return jsonify({"id": id, "by": by()})

    return app
