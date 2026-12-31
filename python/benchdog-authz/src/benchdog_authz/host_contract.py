"""The fixture of the authz host contract (``authzHostFixture`` in ``packages/authz-tests``).

A Python host (Django, FastAPI, Flask) serves these routes with this fixture. Then the Vitest
suite ``authzHostContract`` runs against the server:

- ``GET /me``: 200 ``{"id": <principal id>}``, or 401.
- ``GET /invoices/<id>``: a check of ``read`` on ``fixture.invoice(id)``. 200
  ``{"id": <invoice id>, "by": <principal id>}``, or 401 or 403.
- ``POST /invoices/<id>/approve``: the same, with ``approve``.
- ``GET /invoices``: ``scope`` of ``read`` on ``invoice``, then ``fixture.list(plan)``. 200
  ``{"ids": [...]}``, or 401.

401 has the body ``{"error": "unauthenticated"}``. 403 has
``{"error": "forbidden", "reason": <reason>, "policy"?: <policy>}`` (see ``denied_body``).

The host gives ``fixture.context`` of the ``x-freeze`` header as the context of each check.
"""

import re
from dataclasses import dataclass

from .authz import Authz, create_authz
from .decide import evaluate_plan
from .memory import MemoryGrantStore, memory_engine
from .types import Context, Grant, Policy, Principal, QueryPlan, Resource

AUTHZ_HOST_POLICY: Policy = {
    "roles": {
        "viewer": {"permissions": ["invoice.read"]},
        "approver": {"permissions": ["invoice.read", "invoice.approve"]},
    },
    "rules": [
        {
            "name": "mfa-for-approve",
            "effect": "deny",
            "permissions": ["invoice.approve"],
            "when": {"not": {"in": ["mfa", {"ref": "principal.attributes.amr"}]}},
        },
        {
            "name": "owner-reads-own",
            "effect": "allow",
            "permissions": ["invoice.read"],
            "when": {"eq": [{"ref": "resource.attributes.ownerId"}, {"ref": "principal.id"}]},
        },
        {
            "name": "freeze",
            "effect": "deny",
            "permissions": ["invoice.*"],
            "when": {"eq": [{"ref": "context.freeze"}, True]},
        },
    ],
}

_USERS: dict[str, Principal] = {
    "val": {"id": "val", "kind": "user", "roles": ["viewer"], "attributes": {}},
    "olga": {"id": "olga", "kind": "user", "roles": [], "attributes": {}},
    "amy": {"id": "amy", "kind": "user", "roles": ["approver"], "attributes": {}},
    "mia": {"id": "mia", "kind": "user", "roles": ["approver"], "attributes": {"amr": ["mfa"]}},
    "broken": {"id": "broken", "kind": "user", "roles": ["viewer"], "attributes": {}},
}

_INVOICES: list[Resource] = [
    {"kind": "invoice", "id": "i1", "attributes": {"ownerId": "val"}},
    {"kind": "invoice", "id": "i2", "attributes": {"ownerId": "olga"}},
    {"kind": "invoice", "id": "i3", "attributes": {"ownerId": "zed"}},
]

_BEARER = re.compile(r"^Bearer (\S+)$")


class FixtureGrants(MemoryGrantStore):
    """A grant store that raises for the subject ``broken``. Thus the contract can test that a
    failure denies."""

    def grants_for(self, subject: str) -> list[Grant]:
        if subject == "broken":
            raise RuntimeError("the grant store is down")
        return super().grants_for(subject)


@dataclass(frozen=True)
class AuthzHostFixture:
    """The ``authz`` of the contract and the functions that the routes use."""

    authz: Authz

    def principal(self, authorization: str | None) -> Principal | None:
        """The principal for an ``Authorization: Bearer <id>`` header, or ``None``."""
        found = _BEARER.match(authorization or "")
        if not found:
            return None
        user = _USERS.get(found.group(1))
        return user.copy() if user is not None else None

    def context(self, freeze: str | None) -> Context:
        """The context for an ``x-freeze`` header: ``1`` is a freeze."""
        return {"freeze": freeze == "1"}

    def invoice(self, id: str) -> Resource:
        """The invoice with this id, or a new one with no attributes."""
        for i in _INVOICES:
            if i.get("id") == id:
                return i
        return {"kind": "invoice", "id": id, "attributes": {}}

    def list(self, plan: QueryPlan) -> list[str]:
        """The ids of the fixture invoices that a plan allows."""
        return [i["id"] for i in _INVOICES if "id" in i and evaluate_plan(plan, i)]


def authz_host_fixture() -> AuthzHostFixture:
    """Makes the fixture: the reference engine with the contract policy, and ``FixtureGrants``."""
    return AuthzHostFixture(
        create_authz(memory_engine(AUTHZ_HOST_POLICY), grants=FixtureGrants()),
    )
