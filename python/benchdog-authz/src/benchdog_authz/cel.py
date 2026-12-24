"""Conditions (SPEC 11.3) as CEL expressions, for the engines that use CEL (Cerbos and OpenFGA)."""

import json
from collections.abc import Callable
from typing import Any

from .condition import eval_condition, is_number, is_ref, op_of
from .types import Condition, Operand

_COMPARE = {"lt": "<", "lte": "<=", "gt": ">", "gte": ">="}


def _literal(x: Any) -> str:
    if isinstance(x, list):
        return "[" + ", ".join(_literal(item) for item in x) + "]"
    return json.dumps(x, ensure_ascii=False)


def _is_number_cel(x: str) -> str:
    return f"(type({x}) == int || type({x}) == uint || type({x}) == double)"


def _is_known(op: str, left: Operand, right: Operand) -> bool:
    """True when the result does not need the references (see ``cel_condition``)."""
    if not is_ref(left) and not is_ref(right):
        return True
    if op in _COMPARE and any(not is_ref(o) and not is_number(o) for o in (left, right)):
        return True
    return op == "in" and not is_ref(right) and not isinstance(right, list)


def _write_compare(op: str, left: Operand, right: Operand, a: str, b: str) -> str:
    guards = [_is_number_cel(x) for x, o in ((a, left), (b, right)) if is_ref(o)]
    return "(" + " && ".join([*guards, f"{a} {_COMPARE[op]} {b}"]) + ")"


def _write_in(right: Operand, a: str, b: str) -> str:
    return f"(type({b}) == list && {a} in {b})" if is_ref(right) else f"({a} in {b})"


def _write_leaf(op: str, left: Operand, right: Operand, ref: Callable[[str], str]) -> str:
    a = ref(left["ref"]) if is_ref(left) else _literal(left)
    b = ref(right["ref"]) if is_ref(right) else _literal(right)
    if op == "eq":
        return f"({a} == {b})"
    if op == "ne":
        return f"({a} != {b})"
    if op == "in":
        return _write_in(right, a, b)
    if op in _COMPARE:
        return _write_compare(op, left, right, a, b)
    raise ValueError(f'Authz: "{op}" is not a condition of SPEC 11.3.')


def cel_condition(c: Condition, ref: Callable[[str], str]) -> str:
    """Writes a condition (SPEC 11.3) as a CEL expression.

    ``ref`` writes a reference. It must give ``null`` for a missing value. Each comparison has a
    type guard, so that a CEL error never takes the place of ``false``: under ``!``, an error does
    not give ``true``. When the result is known without the references (two literals, or a
    literal that makes a comparison false), the function writes ``true`` or ``false``, because
    the CEL type check rejects some of these expressions.
    """

    def write(x: Condition) -> str:
        if isinstance(x, bool):
            return "true" if x else "false"
        op = op_of(x)
        if op in ("and", "or"):
            parts = [write(item) for item in x[op]]
            return "(" + (" && " if op == "and" else " || ").join(parts) + ")"
        if op == "not":
            return "!" + write(x["not"])
        left, right = x[op]
        if _is_known(op, left, right):
            return "true" if eval_condition(x, {}) else "false"
        return _write_leaf(op, left, right, ref)

    return write(c)
