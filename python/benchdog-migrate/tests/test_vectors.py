import json
from pathlib import Path
from typing import Any

import pytest

from benchdog_migrate import (
    APPROVAL,
    AUTOMATION_OK,
    CAPABILITIES,
    GATES,
    PHASES,
    RETREATS,
    ROLLBACK_FROM,
    STATUSES,
    backfill_config,
    behaviour,
    compare_values,
    next_batch,
    transition,
    validate_plan,
    verify_policy,
)

SPEC = Path(__file__).resolve().parents[3] / "spec"


def read(name: str) -> Any:
    return json.loads((SPEC / "vectors" / "migrate" / f"{name}.json").read_text(encoding="utf-8"))


PHASES_DOC = read("phases")
TRANSITIONS = read("transitions")
BEHAVIOUR = read("behaviour")
CAPABILITIES_DOC = read("capabilities")
PLAN = read("plan")
BACKFILL = read("backfill")
COMPARE = read("compare")


def names(cases: list[dict[str, Any]]) -> list[str]:
    return [c["name"] for c in cases]


def test_phases_has_the_phases_the_gates_and_the_edges_of_the_core() -> None:
    assert PHASES_DOC["phases"] == list(PHASES)
    assert PHASES_DOC["statuses"] == list(STATUSES)
    assert PHASES_DOC["gates"] == {phase: list(gates) for phase, gates in GATES.items()}
    assert PHASES_DOC["automationOk"] == sorted(AUTOMATION_OK)
    assert PHASES_DOC["approval"] == sorted(APPROVAL)
    assert PHASES_DOC["retreats"] == {phase: list(to) for phase, to in RETREATS.items()}
    assert PHASES_DOC["rollbackFrom"] == list(ROLLBACK_FROM)


@pytest.mark.parametrize("case", TRANSITIONS["cases"], ids=names(TRANSITIONS["cases"]))
def test_transition(case: dict[str, Any]) -> None:
    request = dict(case["request"])
    if request.get("facts") == "good":
        request["facts"] = TRANSITIONS["facts"]
    policy = case.get("policy", TRANSITIONS["policy"])
    assert transition(case["state"], request, policy) == case["expect"]  # type: ignore[arg-type]


@pytest.mark.parametrize("case", BEHAVIOUR["cases"], ids=names(BEHAVIOUR["cases"]))
def test_behaviour(case: dict[str, Any]) -> None:
    assert behaviour(case["phase"], case["status"], case["variant"]) == case["expect"]


def test_capabilities_has_the_capabilities_of_the_core() -> None:
    assert CAPABILITIES_DOC["stores"] == CAPABILITIES


@pytest.mark.parametrize("case", PLAN["cases"], ids=names(PLAN["cases"]))
def test_validate_plan(case: dict[str, Any]) -> None:
    assert validate_plan(case["plan"]) == case["expect"]


@pytest.mark.parametrize("case", PLAN["config"], ids=names(PLAN["config"]))
def test_backfill_config(case: dict[str, Any]) -> None:
    assert backfill_config(case["plan"]) == case["expect"]


@pytest.mark.parametrize("case", PLAN["policy"], ids=names(PLAN["policy"]))
def test_verify_policy(case: dict[str, Any]) -> None:
    assert verify_policy(case["plan"]) == case["expect"]


@pytest.mark.parametrize("case", BACKFILL["cases"], ids=names(BACKFILL["cases"]))
def test_next_batch(case: dict[str, Any]) -> None:
    assert next_batch(case["job"], case["config"], case["signals"]) == case["expect"]


@pytest.mark.parametrize("case", COMPARE["cases"], ids=names(COMPARE["cases"]))
def test_compare_values(case: dict[str, Any]) -> None:
    # `is`, not `==`: the result is a bool, as `toBe` checks in the TypeScript test.
    assert compare_values(case["expected"], case["actual"], case["rules"]) is case["match"]
    assert compare_values(case["actual"], case["expected"], case["rules"]) is case["match"]
