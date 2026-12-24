"""Query plans as filters for an ORM or a query builder (SPEC 11.7)."""

from collections.abc import Callable, Mapping
from typing import Any, Generic, Literal, Protocol, TypeAlias, TypeVar

from .condition import is_number, is_ref, op_of
from .types import Condition, Operand, QueryPlan, UnsupportedPlanError

T = TypeVar("T")

FilterOp: TypeAlias = Literal[
    "eq", "ne", "lt", "lte", "gt", "gte", "in", "notIn", "isNull", "notNull"
]
"""The comparisons that a filter builder makes."""

FilterFields: TypeAlias = Mapping[str, str] | Callable[[str], str | None]
"""The column for each reference: ``resource.id``, ``resource.tenant``,
``resource.attributes.<key>``."""

_FLIP: dict[str, FilterOp] = {"lt": "gt", "lte": "gte", "gt": "lt", "gte": "lte"}
_NEGATE: dict[str, FilterOp] = {"lt": "gte", "lte": "gt", "gt": "lte", "gte": "lt"}
_ORDER: dict[str, FilterOp] = {"lt": "lt", "lte": "lte", "gt": "gt", "gte": "gte"}


class FilterBuilder(Protocol[T]):
    """Makes the filter of one ORM or query builder (a Django ``Q``, a SQL ``WHERE``)."""

    def always(self) -> T: ...

    def never(self) -> T: ...

    def and_(self, parts: list[T]) -> T: ...

    def or_(self, parts: list[T]) -> T: ...

    def compare(self, field: str, op: FilterOp, value: Any = None) -> T:
        """``value`` is a scalar for eq, ne and the comparisons. It is a list for in and notIn.
        There is no value for isNull and notNull."""
        ...


class _Walker(Generic[T]):
    """Walks a condition and writes its filter with a ``FilterBuilder``."""

    def __init__(self, fields: FilterFields, b: FilterBuilder[T]) -> None:
        self.fields = fields
        self.b = b

    def column(self, ref: str) -> str:
        fields = self.fields
        c = fields(ref) if callable(fields) else fields.get(ref)
        if not c:
            raise UnsupportedPlanError(f"No column for {ref}: the plan cannot be a filter.")
        return c

    def or_(self, parts: list[T]) -> T:
        if not parts:
            return self.b.never()
        return parts[0] if len(parts) == 1 else self.b.or_(parts)

    def and_(self, parts: list[T]) -> T:
        if not parts:
            return self.b.always()
        return parts[0] if len(parts) == 1 else self.b.and_(parts)

    def truth(self, positive: bool) -> T:
        return self.b.always() if positive else self.b.never()

    def in_atom(self, x: Operand, y: Operand, positive: bool) -> T:
        if not is_ref(x):
            raise UnsupportedPlanError("`in` with a column as the list is not a filter.")
        f = self.column(x["ref"])
        if not isinstance(y, list):
            return self.truth(not positive)
        values = [v for v in y if v is not None]
        has_null = len(values) != len(y)
        if positive:
            return self.in_positive(f, values, has_null)
        return self.in_negative(f, values, has_null)

    def in_positive(self, f: str, values: list[Any], has_null: bool) -> T:
        b = self.b
        return self.or_(
            [
                *([b.compare(f, "in", values)] if values else []),
                *([b.compare(f, "isNull")] if has_null else []),
            ]
        )

    def in_negative(self, f: str, values: list[Any], has_null: bool) -> T:
        b = self.b
        if has_null:
            return self.and_(
                [
                    *([b.compare(f, "notIn", values)] if values else []),
                    b.compare(f, "notNull"),
                ]
            )
        if values:
            return self.or_([b.compare(f, "notIn", values), b.compare(f, "isNull")])
        return b.always()

    def eq_atom(self, f: str, o: str, value: Any, positive: bool) -> T:
        b = self.b
        equal = (o == "eq") == positive
        if value is None:
            return b.compare(f, "isNull" if equal else "notNull")
        if equal:
            return b.compare(f, "eq", value)
        return self.or_([b.compare(f, "ne", value), b.compare(f, "isNull")])

    def order_atom(self, f: str, o: str, value: Any, positive: bool) -> T:
        # lt, lte, gt, gte: false for a value that is not a number (SPEC 11.3).
        if not is_number(value):
            return self.truth(not positive)
        if positive:
            return self.b.compare(f, _ORDER[o], value)
        return self.or_([self.b.compare(f, _NEGATE[o], value), self.b.compare(f, "isNull")])

    def compare_atom(self, op: str, x: Operand, y: Operand, positive: bool) -> T:
        # Put the column on the left.
        o = op
        ref, value = x, y
        if not is_ref(x):
            ref, value = y, x
            o = _FLIP.get(op, op)
        f = self.column(ref["ref"])
        if isinstance(value, list):
            raise UnsupportedPlanError("A list value is not a filter.")
        if o in ("eq", "ne"):
            return self.eq_atom(f, o, value, positive)
        if o not in _ORDER:
            raise UnsupportedPlanError(f'"{op}" is not a condition of SPEC 11.3.')
        return self.order_atom(f, o, value, positive)

    def atom(self, op: str, x: Operand, y: Operand, positive: bool) -> T:
        if not is_ref(x) and not is_ref(y):
            raise UnsupportedPlanError("A comparison of two values is not a filter.")
        if is_ref(x) and is_ref(y):
            raise UnsupportedPlanError("A comparison of two columns is not a filter.")
        if op == "in":
            return self.in_atom(x, y, positive)
        return self.compare_atom(op, x, y, positive)

    def walk(self, c: Condition, positive: bool) -> T:
        if isinstance(c, bool):
            return self.truth(c == positive)
        op = op_of(c)
        if op == "not":
            return self.walk(c["not"], not positive)
        if op in ("and", "or"):
            parts = [self.walk(x, positive) for x in c[op]]
            return self.and_(parts) if (op == "and") == positive else self.or_(parts)
        x, y = c[op]
        return self.atom(op, x, y, positive)


def build_filter(plan: QueryPlan, fields: FilterFields, b: FilterBuilder[T]) -> T:
    """Turns a query plan (SPEC 11.7) into a filter.

    The negations go down to the comparisons. Each comparison gets the SQL form that gives the
    SPEC 11.3 result for a NULL column: a missing value is null, ``ne`` and ``not`` are true for
    null, and a comparison is false for null.

    Raises ``UnsupportedPlanError`` for a reference with no column, a comparison of two columns,
    or ``in`` with a column as the list. Then the host must check each record.
    """
    if plan == "always":
        return b.always()
    if plan == "never":
        return b.never()
    if isinstance(plan, str):
        raise UnsupportedPlanError(f"{plan!r} is not a query plan.")
    return _Walker(fields, b).walk(plan["condition"], True)
