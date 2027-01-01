import json
from pathlib import Path

import pytest
from benchdog_authz import QueryPlan, Resource, UnsupportedPlanError, plan
from benchdog_authz.filter_contract import FILTER_COLUMNS, FilterCase, null_filter_cases
from django.db.models import Q

from benchdog_django.authz import QBuilder, q_filter
from tests.authzapp.models import Row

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


def save(resources: list[Resource]) -> None:
    Row.objects.bulk_create(
        Row(id=r["id"], tenant=r.get("tenant"), **r["attributes"]) for r in resources
    )


def test_the_cases_are_the_17_plan_vectors_and_the_14_null_cases() -> None:
    assert (len(plan_cases()), len(null_filter_cases())) == (17, 14)


@pytest.mark.django_db
@pytest.mark.parametrize("case", CASES, ids=[c.name for c in CASES])
def test_q_filter_in_sqlite(case: FilterCase) -> None:
    save(case.resources)
    found = Row.objects.filter(q_filter(case.plan, FILTER_COLUMNS)).order_by("id")
    assert [r.id for r in found] == sorted(case.matches)


@pytest.mark.django_db
def test_q_filter_with_a_function_of_columns() -> None:
    save([{"kind": "item", "id": "a", "attributes": {"ownerId": "u1"}}])
    by_owner: QueryPlan = {"condition": {"eq": [{"ref": "resource.attributes.ownerId"}, "u1"]}}
    columns = {"resource.attributes.ownerId": "ownerId"}
    assert [r.id for r in Row.objects.filter(q_filter(by_owner, columns.get))] == ["a"]


@pytest.mark.django_db
def test_always_and_never_in_a_combination() -> None:
    save(
        [
            {"kind": "item", "id": "a", "attributes": {}},
            {"kind": "item", "id": "b", "attributes": {}},
        ]
    )
    b = QBuilder()
    assert Row.objects.filter(b.or_([b.never(), b.compare("id", "eq", "a")])).count() == 1
    assert Row.objects.filter(b.and_([b.always(), b.compare("id", "ne", "a")])).count() == 1
    assert Row.objects.filter(b.or_([b.always(), b.never()])).count() == 2
    assert Row.objects.filter(b.and_([b.never(), b.always()])).count() == 0


def test_q_filter_raises_for_a_plan_that_is_not_a_filter() -> None:
    with pytest.raises(UnsupportedPlanError):
        q_filter({"condition": {"eq": [{"ref": "resource.attributes.x"}, 1]}}, FILTER_COLUMNS)
    with pytest.raises(UnsupportedPlanError):
        q_filter(
            {"condition": {"eq": [{"ref": "resource.id"}, {"ref": "resource.tenant"}]}},
            FILTER_COLUMNS,
        )


def test_q_filter_of_always_and_never() -> None:
    assert q_filter("always", FILTER_COLUMNS) == Q(pk__isnull=False)
    assert q_filter("never", FILTER_COLUMNS) == Q(pk__in=[])
