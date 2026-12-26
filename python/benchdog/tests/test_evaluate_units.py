from typing import Any

from benchdog.evaluate import apply_schedule, evaluate
from benchdog.expression import equal
from benchdog.values import TimeValue


def test_a_schedule_step_with_a_bad_time_never_applies_and_never_stays() -> None:
    flag: dict[str, Any] = {
        "key": "a",
        "schedule": [
            {"at": "not a time", "set": {"enabled": False}},
            {"at": "2030-01-01T00:00:00Z", "set": {"enabled": False}},
        ],
    }
    result = apply_schedule(flag, 0.0)
    assert result == flag
    due = apply_schedule(flag, 2_000_000_000.0)
    assert due["enabled"] is False
    assert "schedule" not in due


def test_schedule_steps_apply_in_time_order_and_merge_the_gates() -> None:
    flag: dict[str, Any] = {
        "key": "a",
        "gates": {"actors": ["x"]},
        "schedule": [
            {"at": "2020-02-01T00:00:00Z", "set": {"gates": {"boolean": True}}},
            {"at": "2020-01-01T00:00:00Z", "set": {"enabled": True, "gates": {"actors": ["y"]}}},
            {"at": "2099-01-01T00:00:00Z", "set": {"enabled": False}},
        ],
    }
    result = apply_schedule(flag, 1_600_000_000.0)
    assert result["enabled"] is True
    assert result["gates"] == {"actors": ["y"], "boolean": True}
    assert result["schedule"] == [flag["schedule"][2]]


def test_a_rollout_whose_weights_are_too_small_serves_its_last_variation() -> None:
    flag: dict[str, Any] = {
        "key": "a",
        "type": "string",
        "variations": [{"key": "x", "value": "X"}, {"key": "y", "value": "Y"}],
        "offVariation": "x",
        "onVariation": "y",
        "fallthrough": {
            "rollout": [{"variation": "x", "weight": 0}, {"variation": "y", "weight": 0}]
        },
    }
    result = evaluate({"flags": {"a": flag}}, "a", {"actor": {"id": "u"}}, None)
    assert (result.variation, result.reason, result.gate) == ("y", "SPLIT", "fallthrough")


def test_equal_compares_times_booleans_numbers_and_strings() -> None:
    assert equal(TimeValue(1.0), TimeValue(1.0))
    assert not equal(TimeValue(1.0), TimeValue(2.0))
    assert not equal(TimeValue(1.0), 1)
    assert not equal(1, TimeValue(1.0))
    assert equal(True, True)
    assert not equal(True, False)
    assert not equal(True, 1)
    assert not equal(1, False)
    assert equal(1, 1.0)
    assert equal("a", "a")
    assert not equal("a", 1)
    assert equal(None, None)
    assert not equal([], [])
