import json
import sqlite3
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any, TypeAlias

import pytest

from benchdog_authz import (
    Condition,
    FilterOp,
    QueryPlan,
    Resource,
    UnsupportedPlanError,
    build_filter,
    evaluate_plan,
    json_equal,
    plan,
)
from benchdog_authz.filter_contract import FILTER_COLUMNS, FilterCase, null_filter_cases

SPEC = Path(__file__).resolve().parents[3] / "spec"
PLAN = json.loads((SPEC / "vectors" / "authz" / "plan.json").read_text())


def plan_cases() -> list[FilterCase]:
    return [
        FilterCase(
            f"plan.json: {c['name']}",
            plan(PLAN["policy"], c["principal"], c["action"], c["kind"], c["context"]),
            c["resources"],
            c["expect"]["matches"],
        )
        for c in PLAN["cases"]
    ]


CASES = [*plan_cases(), *null_filter_cases()]
IDS = [c.name for c in CASES]


def column(ref: str) -> str | None:
    """The column of a reference: ``resource.attributes.<key>`` is the column ``<key>``."""
    if ref in ("resource.id", "resource.tenant"):
        return ref.split(".")[1]
    prefix = "resource.attributes."
    return ref[len(prefix) :] if ref.startswith(prefix) else None


def row(r: Resource) -> dict[str, Any]:
    return {"id": r.get("id"), "tenant": r.get("tenant"), **r["attributes"]}


# An in-memory builder with SQL rules: a comparison with NULL is unknown (None here), and a row
# matches only when the filter is true.
Sql: TypeAlias = Callable[[dict[str, Any]], bool | None]


class MemorySql:
    def always(self) -> Sql:
        return lambda row: True

    def never(self) -> Sql:
        return lambda row: False

    def and_(self, parts: list[Sql]) -> Sql:
        def f(row: dict[str, Any]) -> bool | None:
            v = [p(row) for p in parts]
            return False if False in v else None if None in v else True

        return f

    def or_(self, parts: list[Sql]) -> Sql:
        def f(row: dict[str, Any]) -> bool | None:
            v = [p(row) for p in parts]
            return True if True in v else None if None in v else False

        return f

    def compare(self, field: str, op: FilterOp, value: Any = None) -> Sql:
        def f(row: dict[str, Any]) -> bool | None:
            x = row.get(field)
            if op == "isNull":
                return x is None
            if op == "notNull":
                return x is not None
            if x is None:
                return None
            if op == "eq":
                return json_equal(x, value)
            if op == "ne":
                return not json_equal(x, value)
            if op == "in":
                return any(json_equal(x, v) for v in value)
            if op == "notIn":
                return not any(json_equal(x, v) for v in value)
            if op == "lt":
                return bool(x < value)
            if op == "lte":
                return bool(x <= value)
            if op == "gt":
                return bool(x > value)
            return bool(x >= value)

        return f


@pytest.mark.parametrize("case", CASES, ids=IDS)
def test_filter_with_sql_null_rules_in_memory(case: FilterCase) -> None:
    f = build_filter(case.plan, column, MemorySql())
    assert [r.get("id") for r in case.resources if f(row(r)) is True] == case.matches
    assert [r.get("id") for r in case.resources if evaluate_plan(case.plan, r)] == case.matches


@pytest.mark.parametrize("case", null_filter_cases(), ids=lambda c: c.name)
def test_filter_with_a_dict_of_columns(case: FilterCase) -> None:
    f = build_filter(case.plan, FILTER_COLUMNS, MemorySql())
    assert [r.get("id") for r in case.resources if f(row(r)) is True] == case.matches


# A small SQL builder: a filter is a WHERE clause and its parameters.
Where: TypeAlias = tuple[str, list[Any]]

SQL_OPS = {"eq": "=", "ne": "<>", "lt": "<", "lte": "<=", "gt": ">", "gte": ">="}


class SqliteSql:
    def always(self) -> Where:
        return "1 = 1", []

    def never(self) -> Where:
        return "1 = 0", []

    def _join(self, word: str, parts: list[Where]) -> Where:
        return (
            "(" + f" {word} ".join(sql for sql, _ in parts) + ")",
            [p for _, params in parts for p in params],
        )

    def and_(self, parts: list[Where]) -> Where:
        return self._join("AND", parts)

    def or_(self, parts: list[Where]) -> Where:
        return self._join("OR", parts)

    def compare(self, field: str, op: FilterOp, value: Any = None) -> Where:
        c = '"' + field.replace('"', '""') + '"'
        if op == "isNull":
            return f"{c} IS NULL", []
        if op == "notNull":
            return f"{c} IS NOT NULL", []
        if op in ("in", "notIn"):
            marks = ", ".join("?" for _ in value)
            return f"{c} {'IN' if op == 'in' else 'NOT IN'} ({marks})", list(value)
        return f"{c} {SQL_OPS[op]} ?", [value]


def refs(c: Condition) -> Iterator[str]:
    if isinstance(c, bool):
        return
    for x in c.values():
        if isinstance(x, dict) and "ref" in x:
            yield x["ref"]
        elif isinstance(x, dict):
            yield from refs(x)
        elif isinstance(x, list):
            for y in x:
                if isinstance(y, dict):
                    yield from refs(y)


def plan_columns(p: QueryPlan) -> set[str]:
    if isinstance(p, str):
        return set()
    return {c for c in (column(r) for r in refs(p["condition"])) if c is not None}


def sqlite_ids(p: QueryPlan, resources: list[Resource]) -> list[str]:
    rows = [row(r) for r in resources]
    columns = sorted({"id", "tenant", *plan_columns(p), *(k for r in rows for k in r)})
    quoted = ", ".join('"' + c.replace('"', '""') + '"' for c in columns)
    db = sqlite3.connect(":memory:")
    try:
        # No column types: SQLite keeps each value with its own type.
        db.execute(f"CREATE TABLE resources ({quoted})")
        db.executemany(
            f"INSERT INTO resources ({quoted}) VALUES ({', '.join('?' for _ in columns)})",
            [[r.get(c) for c in columns] for r in rows],
        )
        where, params = build_filter(p, column, SqliteSql())
        found = db.execute(f"SELECT id FROM resources WHERE {where}", params).fetchall()
        return sorted(str(i) for (i,) in found)
    finally:
        db.close()


@pytest.mark.parametrize("case", CASES, ids=IDS)
def test_filter_in_sqlite(case: FilterCase) -> None:
    assert sqlite_ids(case.plan, case.resources) == sorted(case.matches)


def test_unsupported_plans_raise() -> None:
    sql = MemorySql()
    with pytest.raises(UnsupportedPlanError):
        build_filter(
            {"condition": {"eq": [{"ref": "resource.attributes.x"}, 1]}}, FILTER_COLUMNS, sql
        )
    with pytest.raises(UnsupportedPlanError):
        build_filter(
            {"condition": {"eq": [{"ref": "resource.id"}, {"ref": "resource.tenant"}]}},
            FILTER_COLUMNS,
            sql,
        )
    with pytest.raises(UnsupportedPlanError):
        build_filter(
            {"condition": {"in": ["x", {"ref": "resource.attributes.team"}]}}, FILTER_COLUMNS, sql
        )
    with pytest.raises(UnsupportedPlanError):
        build_filter({"condition": {"eq": ["x", "x"]}}, FILTER_COLUMNS, sql)


class TextBuilder:
    """A builder that writes the filter as text, so a test sees the exact shape."""

    def always(self) -> str:
        return "T"

    def never(self) -> str:
        return "F"

    def and_(self, parts: list[str]) -> str:
        return "(" + " & ".join(parts) + ")"

    def or_(self, parts: list[str]) -> str:
        return "(" + " | ".join(parts) + ")"

    def compare(self, field: str, op: FilterOp, value: Any = None) -> str:
        return f"{field}.{op}" if value is None else f"{field}.{op}.{json.dumps(value)}"


def text(condition: Condition) -> str:
    return build_filter({"condition": condition}, FILTER_COLUMNS, TextBuilder())


TEAM = {"ref": "resource.attributes.team"}


def test_a_plan_that_is_not_a_query_plan_raises() -> None:
    not_a_plan: Any = "other"
    with pytest.raises(UnsupportedPlanError, match="'other' is not a query plan"):
        build_filter(not_a_plan, FILTER_COLUMNS, TextBuilder())


def test_empty_and_or_parts_give_the_unit() -> None:
    assert text({"and": []}) == "T"
    assert text({"or": []}) == "F"
    assert text({"not": {"or": []}}) == "T"
    assert text({"not": {"and": []}}) == "F"


def test_bool_conditions_follow_the_polarity() -> None:
    assert text(True) == "T"
    assert text(False) == "F"
    assert text({"not": True}) == "F"
    assert text({"not": False}) == "T"


def test_in_with_a_value_that_is_not_a_list() -> None:
    assert text({"in": [TEAM, "x"]}) == "F"
    assert text({"not": {"in": [TEAM, "x"]}}) == "T"


def test_in_with_a_list_and_null() -> None:
    f = "team"
    assert text({"in": [TEAM, ["a", None]]}) == f'({f}.in.["a"] | {f}.isNull)'
    assert text({"in": [TEAM, [None]]}) == f"{f}.isNull"
    assert text({"not": {"in": [TEAM, ["a", None]]}}) == f'({f}.notIn.["a"] & {f}.notNull)'
    assert text({"not": {"in": [TEAM, [None]]}}) == f"{f}.notNull"
    assert text({"not": {"in": [TEAM, ["a"]]}}) == f'({f}.notIn.["a"] | {f}.isNull)'
    assert text({"not": {"in": [TEAM, []]}}) == "T"
    assert text({"in": [TEAM, []]}) == "F"


def test_a_list_value_is_not_a_filter() -> None:
    with pytest.raises(UnsupportedPlanError, match="A list value is not a filter"):
        text({"eq": [TEAM, ["a"]]})


def test_an_unknown_operator_raises() -> None:
    with pytest.raises(UnsupportedPlanError, match=r'"xx" is not a condition of SPEC 11\.3'):
        text({"xx": [TEAM, 1]})


def test_an_order_comparison_with_a_value_that_is_not_a_number() -> None:
    assert text({"lt": [TEAM, "a"]}) == "F"
    assert text({"not": {"lt": [TEAM, "a"]}}) == "T"


def test_the_value_on_the_left_flips_the_operator() -> None:
    assert text({"lt": [3, TEAM]}) == "team.gt.3"
    assert text({"not": {"lt": [3, TEAM]}}) == "(team.lte.3 | team.isNull)"
    assert text({"eq": [None, TEAM]}) == "team.isNull"
    assert text({"ne": ["a", TEAM]}) == '(team.ne."a" | team.isNull)'
