"""The reference decision (SPEC 11.5, 11.6) and the reference query plan (SPEC 11.7)."""

from collections.abc import Iterable
from dataclasses import dataclass

from .condition import Scope, combine, eval_condition, negate, partial
from .types import (
    Condition,
    Context,
    Decision,
    Effect,
    ExplainStep,
    Policy,
    Principal,
    QueryPlan,
    Resource,
    Step,
)


def pattern_matches(pattern: str, permission: str) -> bool:
    """True when a permission pattern matches a permission (SPEC 11.1)."""
    if pattern in ("*", permission):
        return True
    return pattern.endswith(".*") and permission.startswith(pattern[:-1])


def _any_matches(patterns: Iterable[str], permission: str) -> bool:
    return any(pattern_matches(p, permission) for p in patterns)


@dataclass(frozen=True)
class DecisionRow:
    """One step of the decision order (SPEC 11.5), with the condition that makes it match.

    The rows are in order. The first row whose condition is true decides.
    """

    step: Step
    name: str
    allow: bool
    when: Condition


def decision_rows(policy: Policy, principal: Principal, permission: str) -> list[DecisionRow]:
    """The rows that can match ``permission`` for this principal, in the order of SPEC 11.5.

    The order is: deny rules, roles, direct permissions, allow rules. Each group is in sorted
    order (by Unicode code points).
    """

    def rules(effect: Effect) -> list[DecisionRow]:
        matching = [
            r
            for r in policy["rules"]
            if r["effect"] == effect and _any_matches(r["permissions"], permission)
        ]
        return [
            DecisionRow(effect, r["name"], effect == "allow", r["when"])
            for r in sorted(matching, key=lambda r: r["name"])
        ]

    roles = [
        DecisionRow("role", name, True, True)
        for name in sorted(set(principal["roles"]))
        if name in policy["roles"]
        and _any_matches(policy["roles"][name]["permissions"], permission)
    ]
    permissions = [
        DecisionRow("permission", name, True, True)
        for name in sorted(set(principal.get("permissions", [])))
        if pattern_matches(name, permission)
    ]
    return [*rules("deny"), *roles, *permissions, *rules("allow")]


def _policy_name(row: DecisionRow) -> str:
    prefix = "rule" if row.step in ("deny", "allow") else row.step
    return f"{prefix}:{row.name}"


def decision_for(row: DecisionRow | None) -> Decision:
    """Turns a matched row into a decision."""
    if row is None:
        return {"allow": False, "reason": "NO_MATCH"}
    return {
        "allow": row.allow,
        "reason": "ALLOW" if row.allow else "DENY",
        "policy": _policy_name(row),
    }


def _scope_of(principal: Principal, resource: Resource | None, context: Context) -> Scope:
    scope: Scope = {"principal": principal, "context": context}
    if resource is not None:
        scope["resource"] = resource
    return scope


# skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
def decide(
    policy: Policy,
    principal: Principal,
    action: str,
    resource: Resource,
    context: Context | None = None,
    *,
    explain: bool = False,
) -> Decision:
    """The reference decision of SPEC 11.5. With ``explain``, the decision has a trace."""
    scope = _scope_of(principal, resource, context or {})
    trace: list[ExplainStep] = []
    decided: DecisionRow | None = None
    for row in decision_rows(policy, principal, f"{resource['kind']}.{action}"):
        matched = eval_condition(row.when, scope)
        if explain:
            trace.append({"step": row.step, "name": row.name, "matched": matched})
        if matched and decided is None:
            decided = row
            if not explain:
                break
    decision = decision_for(decided)
    if explain:
        decision["trace"] = trace
    return decision


def plan_from_rows(
    rows: list[DecisionRow], principal: Principal, context: Context | None = None
) -> QueryPlan:
    """The plan for rows in decision order (SPEC 11.7).

    A resource is allowed when the first row whose condition is true allows. The conditions on
    the principal and the context are known.
    """
    known = _scope_of(principal, None, context or {})
    allowed: list[Condition] = []
    earlier: list[Condition] = []
    for row in rows:
        when = partial(row.when, known)
        if row.allow:
            allowed.append(combine("and", [*(negate(e) for e in earlier), when]))
        earlier.append(when)
        if when is True:
            break
    return to_plan(combine("or", allowed))


def to_plan(c: Condition) -> QueryPlan:
    """``True`` is ``"always"``, ``False`` is ``"never"``, else a condition plan."""
    if c is True:
        return "always"
    if c is False:
        return "never"
    return {"condition": c}


def from_plan(plan: QueryPlan) -> Condition:
    """A plan as a condition."""
    if isinstance(plan, str):
        return plan == "always"
    return plan["condition"]


def plan(
    policy: Policy,
    principal: Principal,
    action: str,
    kind: str,
    context: Context | None = None,
) -> QueryPlan:
    """The reference plan of SPEC 11.7."""
    return plan_from_rows(decision_rows(policy, principal, f"{kind}.{action}"), principal, context)


def evaluate_plan(plan: QueryPlan, resource: Resource) -> bool:
    """True when a plan allows a resource."""
    if isinstance(plan, str):
        return plan == "always"
    return eval_condition(plan["condition"], {"resource": resource})
