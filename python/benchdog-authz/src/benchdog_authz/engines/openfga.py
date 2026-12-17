"""The OpenFGA engine adapter (extra ``openfga``). It uses the OpenFGA HTTP API.

``sync_openfga`` writes the default model and the policy tuples. ``openfga_engine`` checks with
that model. The core gives the effective roles (ADR 0104), so the roles and the direct
permissions of the principal are contextual tuples of each check. OpenFGA cannot report the rule
that decided, so a decision has no ``policy`` (SPEC 11.5 allows this).
"""

import json
import re
from dataclasses import dataclass
from typing import Any, Final, NotRequired, TypedDict
from urllib.parse import quote

from ..cel import cel_condition
from ..types import (
    Check,
    Condition,
    Context,
    Decision,
    Policy,
    Principal,
    QueryPlan,
    Resource,
    Rule,
    UnsupportedPlanError,
)
from ._http import JsonHttp

__all__ = [
    "OpenFgaEngine",
    "OpenFgaModel",
    "SyncResult",
    "TupleKey",
    "object_id",
    "open_fga_model",
    "openfga_engine",
    "pattern_chain",
    "reads_resource",
    "ref_cel",
    "sync_openfga",
]

_UNSAFE: Final = re.compile(r"[%*#: ]")


def object_id(value: str) -> str:
    """An OpenFGA object id. ``*``, ``#``, ``:``, ``%`` and spaces are not safe in an id."""
    return _UNSAFE.sub(lambda m: f"%{ord(m.group(0)):02X}", value)


def ref_cel(path: str) -> str:
    """A reference of SPEC 11.3 as CEL on the request context. A missing value is null."""
    root, *rest = path.split(".")

    def get(parent: str, key: str) -> str:
        k = json.dumps(key, ensure_ascii=False)
        return f"dyn({k} in {parent} ? {parent}[{k}] : null)"

    if root == "context" and len(rest) == 1:
        return get("context", rest[0])
    if root in ("principal", "resource"):
        if len(rest) == 1 and rest[0] in ("id", "tenant"):
            return get(root, rest[0])
        if len(rest) == 2 and rest[0] == "attributes":
            return get(f"{root}.attributes", rest[1])
    raise ValueError(f'Authz: "{path}" is not a reference of SPEC 11.3.')


def reads_resource(c: Condition) -> bool:
    """True when a condition reads the resource."""

    def walk(x: Any) -> bool:
        if isinstance(x, list):
            return any(walk(item) for item in x)
        if not isinstance(x, dict):
            return False
        if isinstance(x.get("ref"), str):
            return bool(x["ref"].startswith("resource."))
        return any(walk(v) for v in x.values())

    return walk(c)


class _ConditionName(TypedDict):
    name: str


class TupleKey(TypedDict):
    """A tuple key of the OpenFGA API."""

    user: str
    relation: str
    object: str
    condition: NotRequired[_ConditionName]


def pattern_chain(permission: str) -> list[TupleKey]:
    """The chain from a permission to the patterns that match it (SPEC 11.1), as ``parent``
    tuples."""
    parts = permission.split(".")
    patterns = [permission]
    patterns += [".".join(parts[:n]) + ".*" for n in range(len(parts) - 1, 0, -1)]
    patterns.append("*")
    return [
        {
            "user": f"permission:{object_id(patterns[i])}",
            "relation": "parent",
            "object": f"permission:{object_id(patterns[i - 1])}",
        }
        for i in range(1, len(patterns))
    ]


@dataclass(frozen=True)
class OpenFgaModel:
    """The default model and the policy tuples."""

    model: dict[str, Any]
    """The authorization model (JSON, schema 1.1)."""
    tuples: list[TupleKey]
    """The tuples of the policy: role permissions and rules. The sync writes them."""


_MAP_ANY: Final = {"type_name": "TYPE_NAME_MAP", "generic_types": [{"type_name": "TYPE_NAME_ANY"}]}

_PERMISSION_RELATIONS: Final = (
    "parent",
    "granted",
    "denied",
    "granted_r",
    "denied_r",
    "granted_r_any",
    "denied_r_any",
)


def _perm(pattern: str) -> str:
    return f"permission:{object_id(pattern)}"


def _role_tuples(policy: Policy) -> list[TupleKey]:
    return [
        {
            "user": f"role:{object_id(role)}#assignee",
            "relation": "granted",
            "object": _perm(p),
        }
        for role, definition in policy["roles"].items()
        for p in definition["permissions"]
    ]


def _rule_tuples(i: int, rule: Rule) -> list[TupleKey]:
    """The tuples of rule ``i``: ``active`` (with its condition), ``linked`` and its grants."""
    name = f"bd_rule_{i}"
    tuples: list[TupleKey] = [
        {
            "user": "user:*",
            "relation": "active",
            "object": f"rule:{i}",
            "condition": {"name": name},
        },
        {"user": "user:*", "relation": "linked", "object": f"rule:{i}"},
    ]
    relation = ("denied" if rule["effect"] == "deny" else "granted") + (
        "_r" if reads_resource(rule["when"]) else ""
    )
    for p in rule["permissions"]:
        tuples.append({"user": f"rule:{i}#active", "relation": relation, "object": _perm(p)})
        if relation.endswith("_r"):
            tuples.append(
                {"user": f"rule:{i}#linked", "relation": f"{relation}_any", "object": _perm(p)}
            )
    return tuples


def _rule_condition(i: int, rule: Rule) -> dict[str, Any]:
    name = f"bd_rule_{i}"
    return {
        "name": name,
        "expression": cel_condition(rule["when"], ref_cel),
        "parameters": {"principal": _MAP_ANY, "resource": _MAP_ANY, "context": _MAP_ANY},
    }


def _inherited(relation: str, this: dict[str, Any]) -> dict[str, Any]:
    from_parent = {
        "tupleToUserset": {
            "tupleset": {"relation": "parent"},
            "computedUserset": {"relation": relation},
        }
    }
    return {"union": {"child": [this, from_parent]}}


def _either(a: str, b: str) -> dict[str, Any]:
    return {
        "union": {
            "child": [
                {"computedUserset": {"relation": a}},
                {"computedUserset": {"relation": b}},
            ]
        }
    }


def _permission_type(this: dict[str, Any]) -> dict[str, Any]:
    relations: dict[str, Any] = {
        r: this if r == "parent" else _inherited(r, this) for r in _PERMISSION_RELATIONS
    }
    # A check gives the resource, so it uses all the rules.
    relations["check_granted"] = _either("granted", "granted_r")
    relations["check_denied"] = _either("denied", "denied_r")
    active_rule = [{"type": "rule", "relation": "active"}]
    linked_rule = [{"type": "rule", "relation": "linked"}]
    return {
        "type": "permission",
        "relations": relations,
        "metadata": {
            "relations": {
                "parent": {"directly_related_user_types": [{"type": "permission"}]},
                "granted": {
                    "directly_related_user_types": [
                        {"type": "user"},
                        {"type": "role", "relation": "assignee"},
                        *active_rule,
                    ]
                },
                "denied": {"directly_related_user_types": active_rule},
                "granted_r": {"directly_related_user_types": active_rule},
                "denied_r": {"directly_related_user_types": active_rule},
                "granted_r_any": {"directly_related_user_types": linked_rule},
                "denied_r_any": {"directly_related_user_types": linked_rule},
            }
        },
    }


def _role_type(this: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": "role",
        "relations": {"assignee": this},
        "metadata": {
            "relations": {"assignee": {"directly_related_user_types": [{"type": "user"}]}}
        },
    }


def _rule_type(active: list[dict[str, Any]], this: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": "rule",
        "relations": {"active": this, "linked": this},
        "metadata": {
            "relations": {
                "active": {"directly_related_user_types": active},
                "linked": {"directly_related_user_types": [{"type": "user", "wildcard": {}}]},
            }
        },
    }


def open_fga_model(policy: Policy) -> OpenFgaModel:
    """The default model (SPEC 11.5) for OpenFGA, and the policy as tuples.

    - ``role:<name>#assignee`` has the permission patterns of the role (``granted``).
    - Each rule is an object ``rule:<n>``. ``user:*`` is ``active`` on it with a CEL condition.
      The rule is ``granted`` or ``denied`` on its permission patterns.
    - A permission pattern is a ``permission`` object. A check gives the chain from the
      permission to its patterns (``parent``) as contextual tuples, so ``granted from parent``
      matches the patterns (SPEC 11.1).
    - Rules that read the resource use the relations ``granted_r`` and ``denied_r``. A plan
      cannot give the resource attributes to OpenFGA, so the plan uses the rules that do not
      read the resource, and ``linked_r`` (with no condition) to find the others.
    """
    conditions: dict[str, Any] = {}
    # `user:*` with no condition keeps an entry point when the policy has no rules.
    active: list[dict[str, Any]] = [{"type": "user", "wildcard": {}}]
    tuples = _role_tuples(policy)
    for i, rule in enumerate(policy["rules"]):
        name = f"bd_rule_{i}"
        conditions[name] = _rule_condition(i, rule)
        active.append({"type": "user", "wildcard": {}, "condition": name})
        tuples.extend(_rule_tuples(i, rule))
    # One `this` for each model, shared by its types.
    this: dict[str, Any] = {"this": {}}
    model: dict[str, Any] = {
        "schema_version": "1.1",
        "type_definitions": [
            {"type": "user"},
            _role_type(this),
            _rule_type(active, this),
            _permission_type(this),
        ],
        "conditions": conditions,
    }
    return OpenFgaModel(model, tuples)


# The sync.

_BATCH: Final = 100
"""The OpenFGA write limit for one request."""

_POLICY_OBJECT: Final = re.compile(r"^(role|rule|permission):")


def _tuple_key(t: TupleKey) -> str:
    condition = t.get("condition")
    return f"{t['user']}|{t['relation']}|{t['object']}|{condition['name'] if condition else ''}"


def _http(url: str, token: str | None, timeout: float) -> JsonHttp:
    headers = {"authorization": f"Bearer {token}"} if token else None
    return JsonHttp("OpenFGA", url, headers, timeout)


@dataclass(frozen=True)
class SyncResult:
    """The result of ``sync_openfga``."""

    model_id: str
    written: int
    deleted: int


def _policy_tuple(item: dict[str, Any]) -> TupleKey | None:
    """The tuple of a ``read`` item, when it is on a policy object. Else None."""
    key = item["key"]
    if not _POLICY_OBJECT.match(key["object"]):
        return None
    found: TupleKey = {"user": key["user"], "relation": key["relation"], "object": key["object"]}
    if key.get("condition"):
        found["condition"] = {"name": key["condition"]["name"]}
    return found


def _read_policy_tuples(http: JsonHttp, store: str) -> list[TupleKey]:
    """Each tuple of the store that is on a ``role``, ``rule`` or ``permission`` object."""
    existing: list[TupleKey] = []
    continuation = ""
    while True:
        body: dict[str, Any] = {"page_size": 100}
        if continuation:
            body["continuation_token"] = continuation
        page = http.post(f"{store}/read", body)
        found = (_policy_tuple(item) for item in page.get("tuples") or [])
        existing.extend(t for t in found if t is not None)
        continuation = page.get("continuation_token") or ""
        if not continuation:
            return existing


def _write_batches(
    http: JsonHttp, store: str, model_id: str, deletes: list[TupleKey], writes: list[TupleKey]
) -> None:
    for i in range(0, len(deletes), _BATCH):
        keys = [
            {"user": t["user"], "relation": t["relation"], "object": t["object"]}
            for t in deletes[i : i + _BATCH]
        ]
        http.post(
            f"{store}/write",
            {"deletes": {"tuple_keys": keys}, "authorization_model_id": model_id},
        )
    for i in range(0, len(writes), _BATCH):
        http.post(
            f"{store}/write",
            {"writes": {"tuple_keys": writes[i : i + _BATCH]}, "authorization_model_id": model_id},
        )


def sync_openfga(
    policy: Policy,
    *,
    url: str,
    store_id: str,
    token: str | None = None,
    timeout: float = 10.0,
) -> SyncResult:
    """Writes the default model of the policy, and makes the policy tuples in the store equal to
    the tuples of the model.

    The sync deletes the old policy tuples (on ``role``, ``rule`` and ``permission`` objects).
    It does not write grants. Use the new model id in ``openfga_engine``.
    """
    fga = open_fga_model(policy)
    http = _http(url, token, timeout)
    store = f"/stores/{quote(store_id, safe='')}"
    model_id = str(http.post(f"{store}/authorization-models", fga.model)["authorization_model_id"])
    existing = _read_policy_tuples(http, store)
    want = {_tuple_key(t) for t in fga.tuples}
    have = {_tuple_key(t) for t in existing}
    deletes = [t for t in existing if _tuple_key(t) not in want]
    writes = [t for t in fga.tuples if _tuple_key(t) not in have]
    _write_batches(http, store, model_id, deletes, writes)
    return SyncResult(model_id, len(writes), len(deletes))


# The engine.


class OpenFgaEngine:
    """The OpenFGA engine adapter. See the module docstring."""

    def __init__(
        self,
        *,
        url: str,
        store_id: str,
        model_id: str,
        token: str | None = None,
        timeout: float = 10.0,
    ) -> None:
        self.model_id = model_id
        self._store = f"/stores/{quote(store_id, safe='')}"
        self._http = _http(url, token, timeout)

    @staticmethod
    def _user(p: Principal) -> str:
        return f"user:{object_id(p['id'])}"

    def _contextual(self, p: Principal, permission: str) -> list[TupleKey]:
        user = self._user(p)
        roles: list[TupleKey] = [
            {"user": user, "relation": "assignee", "object": f"role:{object_id(r)}"}
            for r in p["roles"]
        ]
        permissions: list[TupleKey] = [
            {"user": user, "relation": "granted", "object": f"permission:{object_id(x)}"}
            for x in p.get("permissions", [])
        ]
        return [*roles, *permissions, *pattern_chain(permission)]

    @staticmethod
    def _facts(p: Principal, r: dict[str, Any], context: Context) -> dict[str, Any]:
        principal: dict[str, Any] = {"id": p["id"], "attributes": p["attributes"]}
        if "tenant" in p:
            principal["tenant"] = p["tenant"]
        resource: dict[str, Any] = {"attributes": r["attributes"]}
        for key in ("id", "tenant"):
            if key in r:
                resource[key] = r[key]
        return {"principal": principal, "resource": resource, "context": context}

    def _has(self, relation: str, p: Principal, permission: str, context: dict[str, Any]) -> bool:
        got = self._http.post(
            f"{self._store}/check",
            {
                "tuple_key": {
                    "user": self._user(p),
                    "relation": relation,
                    "object": f"permission:{object_id(permission)}",
                },
                "contextual_tuples": {"tuple_keys": self._contextual(p, permission)},
                "context": context,
                "authorization_model_id": self.model_id,
            },
        )
        return bool(got.get("allowed") is True)

    def check(
        self,
        principal: Principal,
        action: str,
        resource: Resource,
        context: Context | None = None,
    ) -> Decision:
        permission = f"{resource['kind']}.{action}"
        facts = self._facts(principal, dict(resource), context or {})
        if self._has("check_denied", principal, permission, facts):
            return {"allow": False, "reason": "DENY"}
        if self._has("check_granted", principal, permission, facts):
            return {"allow": True, "reason": "ALLOW"}
        return {"allow": False, "reason": "NO_MATCH"}

    def check_many(
        self, principal: Principal, checks: list[Check], context: Context | None = None
    ) -> list[Decision]:
        return [self.check(principal, c["action"], c["resource"], context) for c in checks]

    def plan(
        self, principal: Principal, action: str, kind: str, context: Context | None = None
    ) -> QueryPlan:
        """OpenFGA has no partial evaluation, and ``ListObjects`` gives only ids. The plan uses
        the rules that do not read the resource. When a rule that reads the resource can change
        the result, the plan cannot hold it (SPEC 11.7), and this method raises
        ``UnsupportedPlanError``."""
        permission = f"{kind}.{action}"
        facts = self._facts(principal, {"attributes": {}}, context or {})

        def has(relation: str) -> bool:
            return self._has(relation, principal, permission, facts)

        if has("denied"):
            return "never"
        granted = has("granted")
        if not granted and not has("granted_r_any"):
            return "never"
        if granted and not has("denied_r_any"):
            return "always"
        raise UnsupportedPlanError(
            f"OpenFGA: the plan for {permission} depends on resource attributes."
        )


def openfga_engine(
    *,
    url: str,
    store_id: str,
    model_id: str,
    token: str | None = None,
    timeout: float = 10.0,
) -> OpenFgaEngine:
    """Makes the OpenFGA engine.

    ``url`` is the OpenFGA HTTP API, for example ``http://127.0.0.1:8080``. ``model_id`` is the
    id that ``sync_openfga`` gave. ``token`` is an API token, for an OpenFGA with preshared-key
    authentication.
    """
    return OpenFgaEngine(
        url=url, store_id=store_id, model_id=model_id, token=token, timeout=timeout
    )
