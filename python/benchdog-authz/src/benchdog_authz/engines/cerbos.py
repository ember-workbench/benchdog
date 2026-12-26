"""The Cerbos engine adapter (extra ``cerbos``). It uses the Cerbos HTTP API.

The default model (SPEC 11.5) is two Cerbos resource policies (``cerbos_policies``). Put them in
the Cerbos policy store, for example as JSON files in the disk store. The engine does not write
policies.
"""

import json
import re
import uuid
from dataclasses import dataclass
from typing import Any, Final, Literal, TypeAlias

from ..cel import cel_condition
from ..condition import combine, negate, op_of
from ..decide import to_plan
from ..types import (
    Check,
    Condition,
    Context,
    Decision,
    Operand,
    Policy,
    Principal,
    QueryPlan,
    Resource,
    UnsupportedPlanError,
)
from ._http import JsonHttp

__all__ = [
    "ANY_ROLE",
    "EXPLAIN_ACTION",
    "RESERVED",
    "CerbosEngine",
    "action_of",
    "cerbos_engine",
    "cerbos_policies",
    "condition_cel",
    "condition_from_plan",
    "plan_node",
    "ref_cel",
]

# CEL.

_IDENT: Final = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")

RESERVED: Final = ("bd_tenant", "bd_has_id", "bd_permissions", "bd_permission", "bd_context")
"""The attribute names that the adapter adds. A host attribute must not use them.

On the resource: ``bd_tenant`` and ``bd_has_id``. On the principal: ``bd_tenant``,
``bd_permissions``, ``bd_permission`` (the permission of the check) and ``bd_context`` (the
context of the check).
"""


def _or_null(parent: str, key: str) -> str:
    if not _IDENT.match(key):
        raise ValueError(f'Cerbos: the attribute name "{key}" must be a CEL identifier.')
    return f"(has({parent}.{key}) ? {parent}.{key} : null)"


def _id_cel(root: str) -> str:
    return "P.id" if root == "principal" else "(R.attr.bd_has_id == true ? R.id : null)"


def ref_cel(path: str) -> str:
    """A reference of SPEC 11.3 as CEL. A missing value is null (SPEC 11.3)."""
    root, *rest = path.split(".")
    key = rest[-1] if rest else ""
    attr = "P.attr" if root == "principal" else "R.attr"
    if root == "context" and len(rest) == 1:
        return _or_null("P.attr.bd_context", key)
    if root in ("principal", "resource"):
        if rest == ["id"]:
            return _id_cel(root)
        if rest == ["tenant"]:
            return _or_null(attr, "bd_tenant")
        if len(rest) == 2 and rest[0] == "attributes":
            return _or_null(attr, key)
    raise ValueError(f'Authz: "{path}" is not a reference of SPEC 11.3.')


def condition_cel(c: Condition) -> str:
    """A condition of SPEC 11.3 as a CEL expression for Cerbos."""
    return cel_condition(c, ref_cel)


# The policies.

ANY_ROLE: Final = "benchdog:principal"
"""The role that the adapter gives each principal, so that the rules with ``roles: ["*"]``
match."""

EXPLAIN_ACTION: Final = "explain"
"""The action of the explain policy."""


def action_of(pattern: str) -> str:
    """A permission pattern (``invoice.read``, ``invoice.*``, ``*``) as a Cerbos action."""
    kind, dot, rest = pattern.partition(".")
    return f"{kind}:{rest}" if dot else pattern


def _cel(x: Any) -> str:
    return json.dumps(x, ensure_ascii=False, separators=(",", ":"))


def _matches(p: str) -> str:
    """True when the pattern ``p`` matches the permission of the check (SPEC 11.1)."""
    return (
        f'({p} == "*" || {p} == P.attr.bd_permission || ({p}.endsWith(".*") && '
        f"P.attr.bd_permission.startsWith({p}.substring(0, size({p}) - 1))))"
    )


def _any_matches(patterns: list[str]) -> str:
    return f"{_cel(patterns)}.exists(p, {_matches('p')})"


def _role_rules(policy: Policy) -> list[dict[str, Any]]:
    return [
        {
            "name": f"bd_role_{i}",
            "actions": [action_of(p) for p in policy["roles"][role]["permissions"]],
            "effect": "EFFECT_ALLOW",
            "roles": [role],
        }
        for i, role in enumerate(sorted(policy["roles"]))
    ]


def _permission_rule() -> dict[str, Any]:
    return {
        "name": "bd_permissions",
        "actions": ["*"],
        "effect": "EFFECT_ALLOW",
        "roles": ["*"],
        "condition": {"match": {"expr": f"P.attr.bd_permissions.exists(p, {_matches('p')})"}},
    }


def _policy_rules(policy: Policy) -> list[dict[str, Any]]:
    return [
        {
            "name": f"bd_rule_{i}",
            "actions": [action_of(p) for p in rule["permissions"]],
            "effect": "EFFECT_DENY" if rule["effect"] == "deny" else "EFFECT_ALLOW",
            "roles": ["*"],
            "condition": {"match": {"expr": condition_cel(rule["when"])}},
        }
        for i, rule in enumerate(policy["rules"])
    ]


def _named(policy: Policy, effect: str) -> str:
    """A CEL list of the names of the rules of one effect that match, and that are true."""
    items = [
        f'({_any_matches(r["permissions"])} && {condition_cel(r["when"])}) ? {_cel(r["name"])} : ""'
        for r in policy["rules"]
        if r["effect"] == effect
    ]
    return "[" + ", ".join(items) + '].filter(n, n != "")'


def _explain_output(policy: Policy) -> str:
    roles = _cel({name: role["permissions"] for name, role in policy["roles"].items()})
    return (
        f'{{"deny": {_named(policy, "deny")}, '
        f'"role": P.roles.filter(r, r in {roles} && {roles}[r].exists(p, {_matches("p")})), '
        f'"permission": P.attr.bd_permissions.filter(p, {_matches("p")}), '
        f'"allow": {_named(policy, "allow")}}}'
    )


def _explain_rule(policy: Policy) -> dict[str, Any]:
    return {
        "name": "bd_explain",
        "actions": [EXPLAIN_ACTION],
        "effect": "EFFECT_ALLOW",
        "roles": ["*"],
        "output": {"when": {"ruleActivated": _explain_output(policy)}},
    }


def cerbos_policies(
    policy: Policy, *, resource_kind: str = "benchdog", version: str = "default"
) -> tuple[dict[str, Any], dict[str, Any]]:
    """The default model (SPEC 11.5) as two Cerbos resource policies (JSON documents).

    - The decision policy (resource ``<kind>``). A Benchdog permission ``<kind>.<action>`` is
      the Cerbos action ``<kind>:<action>``. Deny rules win, as in Cerbos.
    - The explain policy (resource ``<kind>_explain``, action ``explain``). Its one rule has an
      output with the names of all the rules, roles and permissions that match. Cerbos stops at
      the first rule that decides, so the outputs of the decision policy cannot give the first
      name in sorted order.
    """
    if ANY_ROLE in policy["roles"]:
        raise ValueError(f'Cerbos: the role name "{ANY_ROLE}" is for the adapter.')
    rules = [*_role_rules(policy), _permission_rule(), *_policy_rules(policy)]
    return (
        {
            "apiVersion": "api.cerbos.dev/v1",
            "resourcePolicy": {"version": version, "resource": resource_kind, "rules": rules},
        },
        {
            "apiVersion": "api.cerbos.dev/v1",
            "resourcePolicy": {
                "version": version,
                "resource": f"{resource_kind}_explain",
                "rules": [_explain_rule(policy)],
            },
        },
    )


# The plan.

PlanNode: TypeAlias = dict[str, Any]
"""A node of a Cerbos query plan: ``{"operator", "operands"}``, ``{"name"}`` or ``{"value"}``."""


def plan_node(expression: dict[str, Any]) -> PlanNode:
    """A node of the Cerbos HTTP API (``expression``, ``variable`` or ``value``) as a plan node.

    The Cerbos clients give the same shape: ``{"operator", "operands"}``, ``{"name"}`` or
    ``{"value"}``.
    """
    if "expression" in expression:
        return plan_node(expression["expression"])
    if "variable" in expression:
        return {"name": expression["variable"]}
    if "value" in expression:
        return {"value": expression["value"]}
    if "operator" in expression:
        return {
            "operator": expression["operator"],
            "operands": [plan_node(o) for o in expression.get("operands", [])],
        }
    raise UnsupportedPlanError(f"Cerbos: the plan has the node {json.dumps(expression)}.")


@dataclass(frozen=True)
class _Cond:
    condition: Condition


@dataclass(frozen=True)
class _Guard:
    """A type test: ``type(x) == int || ...`` (a number) or ``type(x) == list`` (a list)."""

    guard: Literal["number", "list"]
    x: Operand


@dataclass(frozen=True)
class _Value:
    operand: Operand


@dataclass(frozen=True)
class _TypeName:
    name: str


@dataclass(frozen=True)
class _TypeOf:
    x: Operand


_Out: TypeAlias = _Cond | _Guard | _Value | _TypeName | _TypeOf
"""The result of one node: a condition, a guard, a value, a type name or ``type(x)``."""

_CEL_TYPES: Final = ("int", "uint", "double", "list", "string", "bool", "map", "null_type")
_VARIABLE: Final = re.compile(r"^(?:request\.resource|R)\.(id|attr\.([A-Za-z_][A-Za-z0-9_]*))$")
_PLAN_COMPARE: Final = {
    "lt": "lt",
    "le": "lte",
    "lte": "lte",
    "gt": "gt",
    "ge": "gte",
    "gte": "gte",
}


def _unsupported(what: str) -> UnsupportedPlanError:
    return UnsupportedPlanError(f"Cerbos: the plan has {what}, which a query plan cannot hold.")


def _key(x: Operand) -> str:
    return json.dumps(x, sort_keys=True)


def _variable(name: str) -> _Out:
    if name in _CEL_TYPES:
        return _TypeName(name)
    m = _VARIABLE.match(name)
    if m is None or m.group(2) == "bd_has_id":
        raise _unsupported(f"the variable {name}")
    if m.group(1) == "id":
        return _Value({"ref": "resource.id"})
    if m.group(2) == "bd_tenant":
        return _Value({"ref": "resource.tenant"})
    return _Value({"ref": f"resource.attributes.{m.group(2)}"})


def _is_scalar(v: Any) -> bool:
    return v is None or isinstance(v, str | int | float | bool)


def _value(v: Any) -> _Out:
    if _is_scalar(v) or (isinstance(v, list) and all(_is_scalar(x) for x in v)):
        return _Value(v)
    raise _unsupported(f"the value {json.dumps(v)}")


def _as_condition(x: _Out) -> Condition:
    if isinstance(x, _Cond):
        return x.condition
    if isinstance(x, _Guard):
        if x.guard == "number":
            return {"or": [{"lt": [x.x, 0]}, {"gte": [x.x, 0]}]}
        raise _unsupported("a list type test with no `in` next to it")
    if isinstance(x, _Value) and isinstance(x.operand, bool):
        return x.operand
    raise _unsupported("a value where a condition must be")


def _operand_of(x: _Out) -> Operand:
    if isinstance(x, _Value):
        return x.operand
    raise _unsupported("a condition where a value must be")


def _is_op(n: PlanNode) -> bool:
    return "operator" in n


def _conjuncts(n: PlanNode) -> list[PlanNode]:
    """The operands of nested ``and`` nodes, as one list."""
    if _is_op(n) and n["operator"] == "and":
        return [c for o in n["operands"] for c in _conjuncts(o)]
    return [n]


def _reads_null(test: PlanNode) -> bool:
    """True for ``has(x)`` and ``R.attr.bd_has_id == true``: the tests of a "missing is null"
    value."""
    if not _is_op(test):
        return False
    if test["operator"] == "has":
        return True
    first = test["operands"][0] if test["operands"] else {}
    return test["operator"] == "eq" and "name" in first and str(first["name"]).endswith("bd_has_id")


def _translate_if(test: PlanNode, otherwise: PlanNode, out: _Out) -> _Out:
    """``has(x) ? x : null`` and ``bd_has_id == true ? R.id : null`` read a missing value
    as null. ``out`` is the translated ``then`` operand."""
    if (
        _reads_null(test)
        and "value" in otherwise
        and otherwise["value"] is None
        and isinstance(out, _Value)
    ):
        return out
    raise _unsupported("a conditional value")


def _translate_or(args: list[_Out]) -> _Out:
    # `type(x) == int || type(x) == uint || type(x) == double` is one number guard.
    guards = [a for a in args if isinstance(a, _Guard)]
    if len(guards) == len(args) and len({_key(g.x) for g in guards}) == 1:
        return next((g for g in guards if g.guard == "number"), guards[0])
    return _Cond(combine("or", [_as_condition(a) for a in args]))


def _translate_equal(operator: str, args: list[_Out]) -> _Out:
    a, b = args
    if isinstance(a, _TypeOf) and isinstance(b, _TypeName) and operator == "eq":
        if b.name in ("int", "uint", "double"):
            return _Guard("number", a.x)
        if b.name == "list":
            return _Guard("list", a.x)
    return _Cond({operator: [_operand_of(a), _operand_of(b)]})


def _translate_binary(name: str, args: list[_Out]) -> _Out:
    return _Cond({name: [_operand_of(args[0]), _operand_of(args[1])]})


def _translate_operator(operator: str, args: list[_Out]) -> _Out:
    """The result of an operator node from its translated operands. It never calls
    ``_translate``: a level of the plan costs one stack frame."""
    if operator == "or":
        return _translate_or(args)
    if operator == "not":
        return _Cond(negate(_as_condition(args[0])))
    if operator == "type":
        return _TypeOf(_operand_of(args[0]))
    if operator in ("eq", "ne"):
        return _translate_equal(operator, args)
    if operator == "in":
        return _translate_binary("in", args)
    compare = _PLAN_COMPARE.get(operator)
    if compare is None:
        raise _unsupported(f"the operator {operator}")
    return _translate_binary(compare, args)


def _translate(node: PlanNode) -> _Out:
    if "name" in node:
        return _variable(node["name"])
    if "value" in node:
        return _value(node["value"])
    if not _is_op(node):
        raise _unsupported("an unknown node")
    operator: str = node["operator"]
    operands: list[PlanNode] = node["operands"]
    if operator == "and":
        return _Cond(_and_of([_translate(n) for n in _conjuncts(node)]))
    if operator == "if":
        test, then, otherwise = operands
        return _translate_if(test, otherwise, _translate(then))
    return _translate_operator(operator, [_translate(n) for n in operands])


def _implied(part: Condition, g: _Guard) -> bool:
    if not isinstance(part, dict):
        return False
    name = op_of(part)
    ops = part[name]
    if not isinstance(ops, list):
        return False
    if g.guard == "list":
        return name == "in" and _key(ops[1]) == _key(g.x)
    return name in ("lt", "lte", "gt", "gte") and any(_key(o) == _key(g.x) for o in ops)


def _and_of(args: list[_Out]) -> Condition:
    """``and``. A guard goes away when a comparison next to it tests the same value: the
    comparisons of SPEC 11.3 are false for other types."""
    parts = [_as_condition(a) for a in args if not isinstance(a, _Guard)]
    for g in args:
        if isinstance(g, _Guard) and not any(_implied(p, g) for p in parts):
            parts.append(_as_condition(g))
    return combine("and", parts)


def condition_from_plan(node: PlanNode) -> Condition:
    """Translates the condition of a Cerbos query plan to a SPEC 11.3 condition (SPEC 11.7)."""
    return _as_condition(_translate(node))


# The engine.

Explain: TypeAlias = dict[str, list[str]]
"""The output of the explain policy: the names for ``deny``, ``role``, ``permission`` and
``allow``."""


def _decision_of(allowed: bool, explain: Explain) -> Decision:
    """The decision from the Cerbos effect and the names that match (SPEC 11.5)."""

    def first(step: str) -> str | None:
        names = sorted(explain.get(step) or [])
        return names[0] if names else None

    deny = first("deny")
    if not allowed:
        if deny is None:
            return {"allow": False, "reason": "NO_MATCH"}
        return {"allow": False, "reason": "DENY", "policy": f"rule:{deny}"}
    if deny is not None:
        raise RuntimeError("Cerbos: the decision and the explain policies do not agree.")
    for step, prefix in (("role", "role"), ("permission", "permission"), ("allow", "rule")):
        name = first(step)
        if name is not None:
            return {"allow": True, "reason": "ALLOW", "policy": f"{prefix}:{name}"}
    raise RuntimeError("Cerbos: the decision and the explain policies do not agree.")


def _explain_val(output: dict[str, Any] | None) -> dict[str, Any] | None:
    """The ``val`` object of an explain output that has no error, or None."""
    if output is None or output.get("error"):
        return None
    val = output.get("val")
    return val if isinstance(val, dict) else None


def _reserved_check(attributes: dict[str, Any], what: str) -> dict[str, Any]:
    for name in RESERVED:
        if name in attributes:
            raise ValueError(f'Cerbos: the {what} attribute "{name}" is for the adapter.')
    return attributes


class CerbosEngine:
    """The Cerbos engine adapter. See the module docstring."""

    def __init__(
        self,
        *,
        url: str = "http://127.0.0.1:3592",
        resource_kind: str = "benchdog",
        version: str = "default",
        headers: dict[str, str] | None = None,
        timeout: float = 10.0,
    ) -> None:
        self.kind = resource_kind
        self.version = version
        self._http = JsonHttp("Cerbos", url, headers, timeout)

    def _principal(self, p: Principal, permission: str, context: Context) -> dict[str, Any]:
        attr = dict(_reserved_check(p["attributes"], "principal"))
        if "tenant" in p:
            attr["bd_tenant"] = p["tenant"]
        attr["bd_permissions"] = p.get("permissions", [])
        attr["bd_permission"] = permission
        attr["bd_context"] = context
        return {"id": p["id"], "roles": list(dict.fromkeys([*p["roles"], ANY_ROLE])), "attr": attr}

    def _resource(self, r: Resource) -> dict[str, Any]:
        attr = dict(_reserved_check(r["attributes"], "resource"))
        if "tenant" in r:
            attr["bd_tenant"] = r["tenant"]
        attr["bd_has_id"] = "id" in r
        return {
            "kind": self.kind,
            "policyVersion": self.version,
            "id": r.get("id", "-"),
            "attr": attr,
        }

    def _check_resources(
        self, principal: dict[str, Any], resource: dict[str, Any], action: str
    ) -> list[dict[str, Any]]:
        response = self._http.post(
            "/api/check/resources",
            {
                "requestId": str(uuid.uuid4()),
                "principal": principal,
                "resources": [
                    {"resource": resource, "actions": [action]},
                    {
                        "resource": {**resource, "kind": f"{self.kind}_explain"},
                        "actions": [EXPLAIN_ACTION],
                    },
                ],
                "includeMeta": True,
            },
        )
        results: list[dict[str, Any]] = response.get("results") or []
        return results

    def _explain(self, results: list[dict[str, Any]]) -> dict[str, Any]:
        """The ``val`` of the explain output. Raises when the response has none."""
        explain = results[1] if len(results) > 1 else None
        outputs = (explain or {}).get("outputs") or []
        output = next((o for o in outputs if o.get("action") == EXPLAIN_ACTION), None)
        val = _explain_val(output)
        if results[:1] == [None] or val is None:
            error = (output or {}).get("error", "")
            raise RuntimeError(f"Cerbos: no explain output for {self.kind}_explain. {error}")
        return val

    def check(
        self,
        principal: Principal,
        action: str,
        resource: Resource,
        context: Context | None = None,
    ) -> Decision:
        permission = f"{resource['kind']}.{action}"
        cerbos_action = action_of(permission)
        results = self._check_resources(
            self._principal(principal, permission, context or {}),
            self._resource(resource),
            cerbos_action,
        )
        explain = self._explain(results)
        allowed = (results[0].get("actions") or {}).get(cerbos_action) == "EFFECT_ALLOW"
        return _decision_of(allowed, explain)

    def check_many(
        self, principal: Principal, checks: list[Check], context: Context | None = None
    ) -> list[Decision]:
        return [self.check(principal, c["action"], c["resource"], context) for c in checks]

    def plan(
        self, principal: Principal, action: str, kind: str, context: Context | None = None
    ) -> QueryPlan:
        permission = f"{kind}.{action}"
        response = self._http.post(
            "/api/plan/resources",
            {
                "requestId": str(uuid.uuid4()),
                "action": action_of(permission),
                "principal": self._principal(principal, permission, context or {}),
                "resource": {"kind": self.kind, "policyVersion": self.version},
            },
        )
        plan_filter = response.get("filter") or {}
        plan_kind = plan_filter.get("kind")
        if plan_kind == "KIND_CONDITIONAL":
            return to_plan(condition_from_plan(plan_node(plan_filter["condition"])))
        if plan_kind == "KIND_ALWAYS_ALLOWED":
            return "always"
        if plan_kind == "KIND_ALWAYS_DENIED":
            return "never"
        raise RuntimeError(f"Cerbos: the plan has the kind {plan_kind}.")

    def loaded(self, principal: Principal) -> bool:
        """True when Cerbos has the two policies for the resource kind."""
        results = self._check_resources(
            self._principal(principal, "benchdog.probe", {}),
            self._resource({"kind": "benchdog", "id": "probe", "attributes": {}}),
            "benchdog:probe",
        )
        # With no policy, Cerbos gives `NO_MATCH` as the matched policy.
        for result in results:
            effects = list(((result.get("meta") or {}).get("actions") or {}).values())
            matched = effects[0].get("matchedPolicy") if effects else None
            if matched != f"resource.{result['resource']['kind']}.v{self.version}":
                return False
        return len(results) == 2


def cerbos_engine(
    *,
    url: str = "http://127.0.0.1:3592",
    resource_kind: str = "benchdog",
    version: str = "default",
    headers: dict[str, str] | None = None,
    timeout: float = 10.0,
) -> CerbosEngine:
    """Makes the Cerbos engine.

    ``url`` is the Cerbos HTTP API, for example ``http://127.0.0.1:3592``. ``resource_kind``
    and ``version`` must be the values that you gave to ``cerbos_policies``.
    """
    return CerbosEngine(
        url=url, resource_kind=resource_kind, version=version, headers=headers, timeout=timeout
    )
