"""The rules of a plan, and the settings that come from it."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import TypeVar

from .capabilities import CAPABILITIES
from .types import (
    BackfillConfig,
    Plan,
    PlanBackfill,
    PlanBackfillLimits,
    PlanCode,
    PlanMismatchBudget,
    PlanShadowReads,
    PlanVerify,
    StoreName,
    Transform,
    VerifyPolicy,
)

_T = TypeVar("_T")


def _columns(transform: Transform) -> dict[str, str] | None:
    """The column expressions of a transform, or None when the transform is a hook."""
    if "hook" in transform:
        return None
    return transform["columns"]


def _same_set(a: Sequence[str], b: Sequence[str]) -> bool:
    return len(a) == len(b) and all(item in b for item in a)


def _unique(names: Sequence[str]) -> list[str]:
    return list(dict.fromkeys(names))


def source_store(plan: Plan) -> StoreName:
    """The store that the plan reads from."""
    store = plan["source"].get("store")
    return plan["adapter"]["store"] if store is None else store


def target_store(plan: Plan) -> StoreName:
    """The store that the plan writes to."""
    store = plan["target"].get("store")
    return plan["adapter"]["store"] if store is None else store


@dataclass(frozen=True)
class _Read:
    """What `validate_plan` reads from a plan before it tests a rule, in the order of the rules."""

    source: StoreName
    target: StoreName
    shape: str
    source_names: list[str]
    target_names: list[str]
    forward: dict[str, str] | None
    reverse: dict[str, str] | None
    trigger: bool


def _read(plan: Plan) -> _Read:
    source = source_store(plan)
    target = target_store(plan)
    shape = plan["shape"]
    source_names = plan["source"]["columns"]
    target_names = [column["name"] for column in plan["target"]["columns"]]
    forward = _columns(plan["transform"]["forward"])
    reverse = _columns(plan["transform"]["reverse"])
    sync = plan.get("sync")
    trigger = sync is not None and (sync.get("mode") == "trigger" or sync.get("triggerNet") is True)
    return _Read(source, target, shape, source_names, target_names, forward, reverse, trigger)


def _shape_codes(plan: Plan, read: _Read) -> list[PlanCode]:
    codes: list[PlanCode] = []
    same_table = plan["source"]["table"] == plan["target"]["table"]
    if read.shape == "same_table" and not same_table:
        codes.append("shape_table")
    if read.shape in ("move_field", "table_rewrite") and same_table:
        codes.append("shape_table")
    if (read.shape == "cross_store") == (read.source == read.target):
        codes.append("shape_store")
    if read.shape == "move_field" and "joinKey" not in plan["target"]:
        codes.append("join_key")
    return codes


def _column_codes(read: _Read) -> list[PlanCode]:
    codes: list[PlanCode] = []
    source_names = read.source_names
    target_names = read.target_names
    if read.shape == "same_table" and any(name in source_names for name in target_names):
        codes.append("column_collision")
    if len(set(target_names)) != len(target_names):
        codes.append("column_duplicate")
    if read.forward is not None and not _same_set(list(read.forward), _unique(target_names)):
        codes.append("forward_columns")
    if read.reverse is not None and not _same_set(list(read.reverse), source_names):
        codes.append("reverse_columns")
    return codes


def _trigger_codes(read: _Read) -> list[PlanCode]:
    if not read.trigger:
        return []
    codes: list[PlanCode] = []
    if read.forward is None or read.reverse is None:
        codes.append("hook_trigger")
    if read.shape == "cross_store" or not CAPABILITIES[read.source]["triggerSync"]:
        codes.append("trigger_unsupported")
    return codes


def _ramp_codes(plan: Plan) -> list[PlanCode]:
    verify = plan.get("verify")
    shadow = None if verify is None else verify.get("shadowReads")
    ramp = None if shadow is None else shadow.get("ramp")
    if ramp is None:
        return []
    ascending = all(index == 0 or step > ramp[index - 1] for index, step in enumerate(ramp))
    if not ascending or not ramp or ramp[-1] != 100:
        return ["ramp_order"]
    return []


def _backfill_codes(plan: Plan, source: StoreName) -> list[PlanCode]:
    codes: list[PlanCode] = []
    config = backfill_config(plan)
    if config["minBatch"] > config["batch"] or config["batch"] > config["maxBatch"]:
        codes.append("batch_bounds")
    if any(name not in CAPABILITIES[source]["throttle"] for name in config["throttle"]):
        codes.append("throttle_unsupported")
    return codes


def validate_plan(plan: Plan) -> list[PlanCode]:
    """The rules that the JSON Schema cannot state.

    The input is a plan that the schema accepts. The result is the codes of the rules that the
    plan breaks, in a fixed order.
    """
    read = _read(plan)
    return [
        *_shape_codes(plan, read),
        *_column_codes(read),
        *_trigger_codes(read),
        *_ramp_codes(plan),
        *_backfill_codes(plan, read.source),
    ]


def backfill_config(plan: Plan) -> BackfillConfig:
    """The backfill settings of a plan, with the defaults."""
    empty: PlanBackfill = {}
    b = plan.get("backfill") or empty
    no_limits: PlanBackfillLimits = {}
    limits = b.get("limits") or no_limits
    batch = _or(b.get("batch"), 1000)
    throttle = b.get("throttle")
    return {
        "batch": batch,
        "minBatch": _or(b.get("minBatch"), min(100, batch)),
        "maxBatch": _or(b.get("maxBatch"), max(10000, batch)),
        "targetBatchMs": _or(b.get("targetBatchMs"), 1000),
        "sleepMs": _or(b.get("sleepMs"), 100),
        "backoffMs": _or(b.get("backoffMs"), 5000),
        "throttle": ["fixed"] if throttle is None else list(throttle),
        "limits": {
            "replicationLagMs": _or(limits.get("replicationLagMs"), 5000),
            "lockWaits": _or(limits.get("lockWaits"), 0),
            "load": _or(limits.get("load"), 0.8),
            "apiRemaining": _or(limits.get("apiRemaining"), 0.2),
        },
    }


def verify_policy(plan: Plan) -> VerifyPolicy:
    """What the gates ask for, from the `verify` section of a plan.

    The defaults are the safe ones.
    """
    empty: PlanVerify = {}
    v = plan.get("verify") or empty
    no_shadow: PlanShadowReads = {}
    no_budget: PlanMismatchBudget = {}
    shadow_reads = "shadowReads" in v
    shadow = v.get("shadowReads") or no_shadow
    budget = v.get("mismatchBudget") or no_budget
    return {
        "fullDiff": _or(v.get("fullDiff"), False),
        "shadowReads": shadow_reads,
        "minSamples": _or(shadow.get("minSamples"), 1000 if shadow_reads else 0),
        "offlineBudget": _or(budget.get("offline"), 0),
        "shadowRate": _or(budget.get("shadowRate"), 0),
        "soakHours": _or(v.get("soakHours"), 24),
    }


def _or(value: _T | None, default: _T) -> _T:
    """`value`, or `default` when `value` is None. A zero or a False is a value."""
    return default if value is None else value
