"""Conditions (SPEC 11.3): evaluation, partial evaluation and JSON equality."""

from typing import Any, Final, Literal, TypeAlias

from .types import Condition, Operand

Scope: TypeAlias = dict[str, Any]
"""The values that references read: ``principal``, ``resource`` and ``context`` (SPEC 11.3)."""


class _Unknown:
    """A value that a reference cannot read yet (in a partial evaluation)."""

    def __repr__(self) -> str:
        return "UNKNOWN"


UNKNOWN: Final = _Unknown()


def is_ref(x: object) -> bool:
    """True when an operand is a reference ``{"ref": path}``."""
    return isinstance(x, dict) and "ref" in x


def is_number(x: object) -> bool:
    """True for a JSON number. A bool is not a number, also in Python."""
    return isinstance(x, int | float) and not isinstance(x, bool)


def _read(scope: Scope, path: str) -> Any:
    value: Any = scope
    for part in path.split("."):
        if not isinstance(value, dict):
            return None
        if part not in value:
            return UNKNOWN if value is scope else None
        value = value[part]
    return value


def _value(x: Operand, scope: Scope) -> Any:
    return _read(scope, x["ref"]) if is_ref(x) else x


def _list_equal(a: Any, b: Any) -> bool:
    return (
        isinstance(a, list)
        and isinstance(b, list)
        and len(a) == len(b)
        and all(json_equal(x, y) for x, y in zip(a, b, strict=True))
    )


def _dict_equal(a: Any, b: Any) -> bool:
    return (
        isinstance(a, dict)
        and isinstance(b, dict)
        and sorted(a) == sorted(b)
        and all(json_equal(a[k], b[k]) for k in a)
    )


def _scalar_equal(a: Any, b: Any) -> bool:
    for kind in (_is_bool, is_number, _is_none, _is_str):
        if kind(a) or kind(b):
            return kind(a) and kind(b) and a == b
    return False


def _is_bool(x: object) -> bool:
    return isinstance(x, bool)


def _is_none(x: object) -> bool:
    return x is None


def _is_str(x: object) -> bool:
    return isinstance(x, str)


def json_equal(a: Any, b: Any) -> bool:
    """JSON equality (SPEC 11.3.1).

    Numbers are equal when their values are equal (``1`` and ``1.0``). A bool is never equal
    to a number. Python says ``True == 1``, so this function checks the types first.
    """
    if isinstance(a, list) or isinstance(b, list):
        return _list_equal(a, b)
    if isinstance(a, dict) or isinstance(b, dict):
        return _dict_equal(a, b)
    return _scalar_equal(a, b)


_ORDER: Final = {
    "lt": lambda a, b: a < b,
    "lte": lambda a, b: a <= b,
    "gt": lambda a, b: a > b,
    "gte": lambda a, b: a >= b,
}


def _compare(op: str, a: Any, b: Any) -> bool:
    if op == "eq":
        return json_equal(a, b)
    if op == "ne":
        return not json_equal(a, b)
    if op == "in":
        return isinstance(b, list) and any(json_equal(a, x) for x in b)
    if not is_number(a) or not is_number(b):
        return False
    if op not in _ORDER:
        raise ValueError(f'Authz: "{op}" is not a condition of SPEC 11.3.')
    return bool(_ORDER[op](a, b))


def op_of(c: dict[str, Any]) -> str:
    """The operator of a condition object: its first key."""
    return next(iter(c))


def eval_condition(c: Condition, scope: Scope) -> bool:
    """Evaluates a condition (SPEC 11.3). A reference to a missing value is ``None``."""
    out = partial(c, scope)
    if isinstance(out, bool):
        return out
    # A root that the scope does not have is null, as any other missing value.
    return eval_condition(out, _fill(scope))


def _fill(scope: Scope) -> Scope:
    return {
        "principal": scope.get("principal"),
        "resource": scope.get("resource"),
        "context": scope.get("context"),
    }


def partial(c: Condition, scope: Scope) -> Condition:
    """Partial evaluation.

    This function puts the value of each reference that the scope can read in its place, and
    makes the result simpler. A reference to a root that the scope does not have (for example
    ``resource`` in a plan) stays in the result.
    """
    if isinstance(c, bool):
        return c
    op = op_of(c)
    if op in ("and", "or"):
        return combine("and" if op == "and" else "or", [partial(x, scope) for x in c[op]])
    if op == "not":
        return negate(partial(c["not"], scope))
    x, y = c[op]
    a = _value(x, scope)
    b = _value(y, scope)
    if a is UNKNOWN or b is UNKNOWN:
        return {op: [x if a is UNKNOWN else a, y if b is UNKNOWN else b]}
    return _compare(op, a, b)


def combine(op: Literal["and", "or"], parts: list[Condition]) -> Condition:
    """``and`` or ``or``, with constant folding."""
    unit = op == "and"
    rest: list[Condition] = []
    for p in parts:
        if isinstance(p, bool):
            if p is not unit:
                return not unit
            continue
        rest.append(p)
    if not rest:
        return unit
    if len(rest) == 1:
        return rest[0]
    return {op: rest}


def negate(c: Condition) -> Condition:
    """The negation of a condition. A double ``not`` goes away."""
    if isinstance(c, bool):
        return not c
    if "not" in c:
        result: Condition = c["not"]
        return result
    return {"not": c}
