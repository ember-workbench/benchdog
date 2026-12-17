"""Inputs outside the declared types and the order of reads: the old code gave these results."""

import inspect
import sys
from typing import Any, cast

import pytest

from benchdog_migrate import behaviour, compare_values, gate_open, next_batch, transition
from benchdog_migrate import validate_plan as validate
from benchdog_migrate.runtime.commands import Commands
from benchdog_migrate.runtime.errors import MigrateError
from benchdog_migrate.runtime.ledger import Ledger

POLICY: Any = {
    "offlineBudget": 0,
    "fullDiff": True,
    "shadowReads": True,
    "minSamples": 1,
    "shadowRate": 0,
    "soakHours": 1,
}


def depth() -> int:
    frame: Any = sys._getframe()
    count = 0
    while frame is not None:
        count += 1
        frame = frame.f_back
    return count


def test_a_deep_value_takes_two_frames_for_each_level() -> None:
    levels = 200
    value: Any = 1
    for _ in range(levels):
        value = [value]
    limit = sys.getrecursionlimit()
    sys.setrecursionlimit(depth() + 2 * levels + 40)
    try:
        assert compare_values(value, value) is True
    finally:
        sys.setrecursionlimit(limit)


def test_a_request_with_no_actor_raises_before_the_phase_checks() -> None:
    for state, action in [
        ({"phase": "closed", "status": "active"}, "advance"),
        ({"phase": "planned", "status": "active"}, "explode"),
        ({"phase": "zz", "status": "active"}, "advance"),
    ]:
        with pytest.raises(KeyError) as caught:
            transition(cast(Any, state), cast(Any, {"action": action}), POLICY)
        assert caught.value.args == ("actor",)


def test_a_gate_that_cannot_be_a_key_is_closed() -> None:
    assert gate_open(cast(Any, ["expand_applied"]), {}, POLICY) is False
    assert gate_open(cast(Any, {}), {"expandApplied": True}, POLICY) is False


def test_a_phase_that_cannot_be_a_key_is_the_last_phase() -> None:
    assert behaviour(cast(Any, ["planned"]), "active", None) == behaviour(
        cast(Any, "closed"), "active", None
    )


def test_the_limits_of_a_config_are_read_before_the_observe_guard() -> None:
    config: Any = {"throttle": ["observe_guard"]}
    with pytest.raises(KeyError) as caught:
        next_batch({"batchSize": 10}, config, {"observeGuard": "harm"})
    assert caught.value.args == ("limits",)


def plan_of(**parts: Any) -> Any:
    return {"adapter": {"store": "postgres"}, "shape": "same_table", **parts}


def test_a_malformed_plan_raises_the_first_missing_key_of_the_old_order() -> None:
    no_transform = plan_of(source={"columns": []}, target={"columns": []})
    with pytest.raises(KeyError) as caught:
        validate(no_transform)
    assert caught.value.args == ("transform",)
    no_columns = plan_of(source={}, target={})
    with pytest.raises(KeyError) as caught:
        validate(no_columns)
    assert caught.value.args == ("columns",)


def commands(options: dict[str, Any]) -> Commands:
    return Commands(cast(Any, None), options, lambda line: None)


def test_a_command_that_cannot_be_a_key_is_unknown() -> None:
    options = {"reason": None, "actor": "ana", "automation": False}
    with pytest.raises(MigrateError) as caught:
        commands(options).run(cast(Any, ["plan"]), None, None)
    assert str(caught.value) == "Unknown command ['plan']."


def test_the_reason_option_is_read_before_any_work() -> None:
    options = {"actor": "ana", "automation": False}
    with pytest.raises(KeyError) as caught:
        commands(options).run("plan", None, None)
    assert caught.value.args == ("reason",)


def test_the_public_methods_of_the_ledger_keep_their_parameters() -> None:
    def shape(method: Any) -> list[tuple[str, str, object]]:
        parameters = inspect.signature(method).parameters.values()
        return [
            (p.name, p.kind.name, None if p.default is p.empty else p.default) for p in parameters
        ]

    keyword = "KEYWORD_ONLY"
    plain = "POSITIONAL_OR_KEYWORD"
    assert shape(Ledger.apply) == [
        ("self", plain, None),
        ("id", plain, None),
        ("action", keyword, None),
        ("origin", keyword, None),
        ("to", keyword, None),
        ("actor", keyword, None),
        ("approved_by", keyword, None),
        ("reason", keyword, None),
        ("read_percent", keyword, None),
    ]
    assert shape(Ledger.note) == [
        ("self", plain, None),
        ("id", plain, None),
        ("action", plain, None),
        ("row", plain, None),
        ("to_phase", plain, None),
        ("actor", plain, None),
        ("reason", plain, None),
    ]
    assert shape(Ledger.add_check) == [
        ("self", plain, None),
        ("id", plain, None),
        ("kind", keyword, None),
        ("direction", keyword, None),
        ("rows_compared", keyword, None),
        ("mismatches", keyword, None),
        ("name", keyword, None),
        ("sample_keys", keyword, ()),
    ]
