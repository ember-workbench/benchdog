"""The host-facing API: merge, check, scope and the decision hook (SPEC 11.4 to 11.7)."""

from collections.abc import Callable

from .condition import combine, negate
from .decide import from_plan, to_plan
from .merge import effective_roles
from .sinks import DecisionEvent, TracerLike
from .types import (
    Check,
    Condition,
    Context,
    Decision,
    Grant,
    GrantResource,
    GrantStore,
    PolicyEngine,
    Principal,
    QueryPlan,
    Resource,
    Target,
)

_NO_TENANT = "\u0000none"
"""A tenant that no grant names. It stands for each tenant that no grant names."""


def _error() -> Decision:
    return {"allow": False, "reason": "ERROR"}


def _target_of(principal: Principal, resource: Resource) -> Target:
    target: Target = {"resource": {"kind": resource["kind"]}}
    if "id" in resource:
        target["resource"]["id"] = resource["id"]
    tenant = resource.get("tenant")
    if tenant is None:
        tenant = principal.get("tenant")
    if tenant is not None:
        target["tenant"] = tenant
    return target


def _ref(path: str) -> dict[str, str]:
    return {"ref": path}


class Authz:
    """The host-facing API. Use ``create_authz`` to make one.

    The engine errors give ``{"allow": False, "reason": "ERROR"}``. An error never allows.
    """

    def __init__(
        self,
        engine: PolicyEngine,
        *,
        grants: GrantStore | None = None,
        on_decision: Callable[[DecisionEvent], object] | None = None,
        tracer: TracerLike | None = None,
    ) -> None:
        self.engine = engine
        self.grants = grants
        self.on_decision = on_decision
        self.tracer = tracer

    def _grants_of(self, p: Principal) -> list[Grant]:
        return self.grants.grants_for(p["id"]) if self.grants else []

    def _with_roles(self, p: Principal, grants: list[Grant], target: Target) -> Principal:
        out = p.copy()
        out["roles"] = effective_roles(p, p["roles"], grants, target)
        return out

    def _report(
        self, p: Principal, action: str, resource: Resource, context: Context, d: Decision
    ) -> Decision:
        if self.on_decision:
            self.on_decision(DecisionEvent(p, action, resource, context, d))
        return d

    def can(
        self,
        principal: Principal,
        action: str,
        resource: Resource,
        context: Context | None = None,
    ) -> Decision:
        """Merges the grants for the resource, then checks (SPEC 11.4, 11.5)."""
        context = context if context is not None else {}
        span = (
            self.tracer.start_span(
                "benchdog.authz.check",
                attributes={
                    "benchdog.authz.action": action,
                    "benchdog.authz.resource.kind": resource["kind"],
                    "benchdog.authz.principal.kind": principal["kind"],
                },
            )
            if self.tracer
            else None
        )
        try:
            target = _target_of(principal, resource)
            effective = self._with_roles(principal, self._grants_of(principal), target)
            decision = self.engine.check(effective, action, resource, context)
        except Exception:
            decision = _error()
        if span is not None:
            span.set_attribute("benchdog.authz.allow", decision["allow"])
            span.set_attribute("benchdog.authz.reason", decision["reason"])
            if "policy" in decision:
                span.set_attribute("benchdog.authz.policy", decision["policy"])
            span.end()
        return self._report(principal, action, resource, context, decision)

    def can_many(
        self, principal: Principal, checks: list[Check], context: Context | None = None
    ) -> list[Decision]:
        """The decisions of many checks, in the order of the checks.

        The checks that have the same effective roles share one engine call.
        """
        context = context if context is not None else {}
        try:
            grants = self._grants_of(principal)
        except Exception:
            return [
                self._report(principal, c["action"], c["resource"], context, _error())
                for c in checks
            ]
        out: list[Decision | None] = [None] * len(checks)
        for effective, items in self._group_by_roles(principal, grants, checks):
            got = self._check_group(effective, [checks[i] for i in items], context)
            for i, d in zip(items, got, strict=True):
                c = checks[i]
                out[i] = self._report(principal, c["action"], c["resource"], context, d)
        return [d if d is not None else _error() for d in out]

    def _group_by_roles(
        self, principal: Principal, grants: list[Grant], checks: list[Check]
    ) -> list[tuple[Principal, list[int]]]:
        """Groups the indexes of the checks that have the same effective roles."""
        groups: dict[str, tuple[Principal, list[int]]] = {}
        for i, c in enumerate(checks):
            effective = self._with_roles(principal, grants, _target_of(principal, c["resource"]))
            key = "\n".join(effective["roles"])
            groups.setdefault(key, (effective, []))[1].append(i)
        return list(groups.values())

    def _check_group(
        self, effective: Principal, checks: list[Check], context: Context
    ) -> list[Decision]:
        """One engine call for a group. A failure gives an error decision for each check."""
        try:
            got = self.engine.check_many(effective, checks, context)
            if len(got) != len(checks):
                raise ValueError("Authz: the engine gave the wrong number of decisions.")
        except Exception:
            return [_error() for _ in checks]
        return got

    def scope(
        self, principal: Principal, action: str, kind: str, context: Context | None = None
    ) -> QueryPlan:
        """The resources of ``kind`` that ``can`` allows, as a plan for an ORM adapter."""
        context = context if context is not None else {}
        p = principal
        grants = self._grants_of(p)
        own = p.get("tenant")

        def plan_with(target: Target) -> Condition:
            return from_plan(
                self.engine.plan(self._with_roles(p, grants, target), action, kind, context)
            )

        tenant_ref = _ref("resource.tenant")
        # Each tenant that a grant names (and the principal's tenant) gets its own branch.
        # Resources with no tenant use the principal's tenant (SPEC 11.4). In any other tenant,
        # only global grants apply: a target with a tenant that no grant names stands for them.
        tenants = sorted({t for t in [own, *(g.get("tenant") for g in grants)] if t is not None})

        def in_tenant(t: str | None) -> Condition:
            if t == own:
                parts: list[Condition] = [{"eq": [tenant_ref, None]}]
                if t is not None:
                    parts.append({"eq": [tenant_ref, t]})
                return combine("or", parts)
            return {"eq": [tenant_ref, t]}

        def by_tenant(resource: GrantResource | None = None) -> Condition:
            named: list[str | None] = [*tenants, *([None] if own is None else [])]
            parts: list[Condition] = []
            for t in named:
                target: Target = {}
                if t is not None:
                    target["tenant"] = t
                if resource is not None:
                    target["resource"] = {"kind": resource["kind"], "id": resource["id"]}
                parts.append(combine("and", [in_tenant(t), plan_with(target)]))
            elsewhere = negate(combine("or", [in_tenant(t) for t in named]))
            other: Target = {"tenant": _NO_TENANT}
            if resource is not None:
                other["resource"] = {"kind": resource["kind"], "id": resource["id"]}
            parts.append(combine("and", [elsewhere, plan_with(other)]))
            return combine("or", parts)

        ids = sorted(
            {
                g["resource"]["id"]
                for g in grants
                if "resource" in g and g["resource"]["kind"] == kind
            }
        )
        parts: list[Condition] = [
            combine(
                "and",
                [{"eq": [_ref("resource.id"), i]}, by_tenant({"kind": kind, "id": i})],
            )
            for i in ids
        ]
        rest: Condition = True if not ids else negate({"in": [_ref("resource.id"), ids]})
        parts.append(combine("and", [rest, by_tenant()]))
        return to_plan(combine("or", parts))

    def principal_for(self, principal: Principal, target: Target) -> Principal:
        """The principal with its effective roles for a target."""
        return self._with_roles(principal, self._grants_of(principal), target)


def create_authz(
    engine: PolicyEngine,
    *,
    grants: GrantStore | None = None,
    on_decision: Callable[[DecisionEvent], object] | None = None,
    tracer: TracerLike | None = None,
) -> Authz:
    """Makes the host-facing API (SPEC 11.4 to 11.7).

    With no grant store, only the claim roles count. ``on_decision`` is called after each
    check, for the audit and log sinks. It must not raise. With a ``tracer``, each check gets
    a span ``benchdog.authz.check``.
    """
    return Authz(engine, grants=grants, on_decision=on_decision, tracer=tracer)
