#!/usr/bin/env python3
"""Writes spec/vectors/migrate/*.json with the Python standard library.

This file is a separate statement of the Migrate rules (spec/MIGRATE_VERSION 1). The cores do
not import it. Run it after a change to the rules: `python3 spec/tools/migrate-vectors.py`.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

OUT = Path(__file__).resolve().parent.parent / "vectors" / "migrate"

PHASES = [
    "planned",
    "expanded",
    "dual_writing",
    "backfilling",
    "backfilled",
    "verifying",
    "reads_ramping",
    "cut_over",
    "soaking",
    "cleanup_merged",
    "contracted",
    "closed",
]
ALL_PHASES = [*PHASES, "rolled_back"]
TERMINAL = {"closed", "rolled_back"}
STATUSES = ["active", "paused", "failed"]

# The gates of each forward edge, in the order that `missing` reports them.
GATES: dict[str, list[str]] = {
    "expanded": ["expand_applied"],
    "dual_writing": ["writers_ready"],
    "backfilling": ["writers_ready", "old_builds_drained"],
    "backfilled": ["jobs_succeeded"],
    "verifying": ["backfill_finalized"],
    "reads_ramping": ["invariants_passed", "offline_mismatches", "full_diff_passed", "shadow_mismatches"],
    "cut_over": ["reads_at_100"],
    "soaking": ["reverse_verify_running"],
    "cleanup_merged": ["soak_elapsed", "reverse_mismatches", "reference_scan_clean", "cleanup_deployed"],
    "contracted": ["drop_applied"],
    "closed": ["flag_archived", "scaffolding_removed"],
}
# An edge that does not change what the app reads or writes. Automation can take it.
AUTOMATION_OK = {"backfilled", "soaking", "contracted", "closed"}
APPROVAL = {"cut_over", "cleanup_merged"}
RETREATS = {
    "reads_ramping": ["verifying"],
    "cut_over": ["verifying"],
    "soaking": ["verifying"],
    "verifying": ["backfilling"],
    "backfilled": ["backfilling"],
}
ROLLBACK_FROM = {"planned", "expanded", "dual_writing", "backfilling", "backfilled", "verifying"}

POLICY = {
    "fullDiff": True,
    "shadowReads": True,
    "minSamples": 1000,
    "offlineBudget": 0,
    "shadowRate": 0.001,
    "soakHours": 24,
}
GOOD_FACTS: dict[str, Any] = {
    "expandApplied": True,
    "writers": {"registered": 2, "ready": 2},
    "oldBuildsDrained": True,
    "jobs": {"total": 3, "succeeded": 3},
    "rowsRemaining": 0,
    "invariantsPassed": True,
    "offlineMismatches": 0,
    "fullDiffPassed": True,
    "shadow": {"compared": 5000, "mismatches": 5},
    "readPercent": 100,
    "reverseVerifyRunning": True,
    "soakHoursElapsed": 24,
    "reverseMismatches": 0,
    "referenceCount": 0,
    "cleanupDeployed": True,
    "dropApplied": True,
    "flagArchived": True,
    "scaffoldingRemoved": True,
}
# One way to fail each gate.
BAD_FACTS: dict[str, dict[str, Any]] = {
    "expand_applied": {"expandApplied": False},
    "writers_ready": {"writers": {"registered": 2, "ready": 1}},
    "old_builds_drained": {"oldBuildsDrained": False},
    "jobs_succeeded": {"jobs": {"total": 3, "succeeded": 2}},
    "backfill_finalized": {"rowsRemaining": 4},
    "invariants_passed": {"invariantsPassed": False},
    "offline_mismatches": {"offlineMismatches": 1},
    "full_diff_passed": {"fullDiffPassed": False},
    "shadow_mismatches": {"shadow": {"compared": 5000, "mismatches": 6}},
    "reads_at_100": {"readPercent": 50},
    "reverse_verify_running": {"reverseVerifyRunning": False},
    "soak_elapsed": {"soakHoursElapsed": 23.5},
    "reverse_mismatches": {"reverseMismatches": 2},
    "reference_scan_clean": {"referenceCount": 3},
    "cleanup_deployed": {"cleanupDeployed": False},
    "drop_applied": {"dropApplied": False},
    "flag_archived": {"flagArchived": False},
    "scaffolding_removed": {"scaffoldingRemoved": False},
}
FACT_KEY = {
    "expand_applied": "expandApplied",
    "writers_ready": "writers",
    "old_builds_drained": "oldBuildsDrained",
    "jobs_succeeded": "jobs",
    "backfill_finalized": "rowsRemaining",
    "invariants_passed": "invariantsPassed",
    "offline_mismatches": "offlineMismatches",
    "full_diff_passed": "fullDiffPassed",
    "shadow_mismatches": "shadow",
    "reads_at_100": "readPercent",
    "reverse_verify_running": "reverseVerifyRunning",
    "soak_elapsed": "soakHoursElapsed",
    "reverse_mismatches": "reverseMismatches",
    "reference_scan_clean": "referenceCount",
    "cleanup_deployed": "cleanupDeployed",
    "drop_applied": "dropApplied",
    "flag_archived": "flagArchived",
    "scaffolding_removed": "scaffoldingRemoved",
}

PERSON = {"kind": "person", "id": "ana"}
ROBOT = {"kind": "automation", "id": "guard"}
APPROVER = {"by": "ben"}


def gate_ok(gate: str, facts: dict[str, Any], policy: dict[str, Any]) -> bool:
    key = FACT_KEY[gate]
    if gate == "full_diff_passed" and not policy["fullDiff"]:
        return True
    if gate == "shadow_mismatches" and not policy["shadowReads"]:
        return True
    if key not in facts or facts[key] is None:
        return False
    value = facts[key]
    if gate == "writers_ready":
        return value["registered"] >= 1 and value["ready"] == value["registered"]
    if gate == "jobs_succeeded":
        return value["total"] >= 1 and value["succeeded"] == value["total"]
    if gate == "backfill_finalized":
        return value == 0
    if gate == "offline_mismatches":
        return value <= policy["offlineBudget"]
    if gate == "shadow_mismatches":
        if value["compared"] < policy["minSamples"]:
            return False
        if value["compared"] == 0:
            return True
        return value["mismatches"] / value["compared"] <= policy["shadowRate"]
    if gate == "reads_at_100":
        return value == 100
    if gate == "soak_elapsed":
        return value >= policy["soakHours"]
    if gate in ("reverse_mismatches", "reference_scan_clean"):
        return value == 0
    return value is True


def transition(state: dict[str, str], request: dict[str, Any], policy: dict[str, Any]) -> dict[str, Any]:
    phase, status = state["phase"], state["status"]
    action = request["action"]
    actor = request["actor"]
    to = request.get("to")
    facts = request.get("facts") or {}
    if phase not in ALL_PHASES or status not in STATUSES:
        return {"ok": False, "code": "unknown_phase"}
    if action not in ("advance", "retreat", "rollback", "pause", "resume", "fail", "retry"):
        return {"ok": False, "code": "unknown_action"}
    if phase in TERMINAL:
        return {"ok": False, "code": "terminal"}
    if action in ("advance", "retreat") and to not in ALL_PHASES:
        return {"ok": False, "code": "unknown_phase"}
    if action == "advance":
        if PHASES.index(phase) + 1 >= len(PHASES) or PHASES[PHASES.index(phase) + 1] != to:
            return {"ok": False, "code": "not_next"}
        if status != "active":
            return {"ok": False, "code": "not_active"}
        if actor["kind"] != "person" and to not in AUTOMATION_OK:
            return {"ok": False, "code": "person_required"}
        missing = [gate for gate in GATES[to] if not gate_ok(gate, facts, policy)]
        if missing:
            return {"ok": False, "code": "gate_failed", "missing": missing}
        if to in APPROVAL:
            approval = request.get("approval")
            if not approval:
                return {"ok": False, "code": "approval_required"}
            if approval["by"] == actor["id"]:
                return {"ok": False, "code": "self_approval"}
        return {"ok": True, "phase": to, "status": "active"}
    if action == "retreat":
        if to not in RETREATS.get(phase, []):
            return {"ok": False, "code": "no_edge"}
        return {"ok": True, "phase": to, "status": status}
    if action == "rollback":
        if phase not in ROLLBACK_FROM:
            return {"ok": False, "code": "no_edge"}
        if actor["kind"] != "person":
            return {"ok": False, "code": "person_required"}
        return {"ok": True, "phase": "rolled_back", "status": "active"}
    if action == "pause":
        if status != "active":
            return {"ok": False, "code": "bad_status"}
        return {"ok": True, "phase": phase, "status": "paused"}
    if action == "fail":
        if status == "failed":
            return {"ok": False, "code": "bad_status"}
        return {"ok": True, "phase": phase, "status": "failed"}
    want = "paused" if action == "resume" else "failed"
    if status != want:
        return {"ok": False, "code": "bad_status"}
    if actor["kind"] != "person":
        return {"ok": False, "code": "person_required"}
    return {"ok": True, "phase": phase, "status": "active"}


def transition_cases() -> list[dict[str, Any]]:
    cases: list[dict[str, Any]] = []

    def add(name: str, state: dict[str, str], request: dict[str, Any], policy: dict[str, Any] = POLICY) -> None:
        # To keep the file small, a case names the shared facts ("good") and leaves out the
        # shared policy. A test puts them back before it calls the core.
        case: dict[str, Any] = {"name": name, "state": state, "request": dict(request)}
        if request.get("facts") is GOOD_FACTS:
            case["request"]["facts"] = "good"
        if policy is not POLICY:
            case["policy"] = policy
        case["expect"] = transition(state, request, policy)
        cases.append(case)

    # Each phase and each target, for a person and for automation, with every gate open.
    for phase in ALL_PHASES:
        for to in ALL_PHASES:
            for actor in (PERSON, ROBOT):
                for action in ("advance", "retreat"):
                    add(
                        f"{action} {phase} to {to} by {actor['kind']}",
                        {"phase": phase, "status": "active"},
                        {"action": action, "to": to, "actor": actor, "approval": APPROVER, "facts": GOOD_FACTS},
                    )
    # Each gate, closed alone and with no fact.
    for index, to in enumerate(PHASES[1:]):
        phase = PHASES[index]
        for gate in GATES[to]:
            add(
                f"advance to {to} with {gate} closed",
                {"phase": phase, "status": "active"},
                {"action": "advance", "to": to, "actor": PERSON, "approval": APPROVER, "facts": {**GOOD_FACTS, **BAD_FACTS[gate]}},
            )
            no_fact = {key: value for key, value in GOOD_FACTS.items() if key != FACT_KEY[gate]}
            add(
                f"advance to {to} with no fact for {gate}",
                {"phase": phase, "status": "active"},
                {"action": "advance", "to": to, "actor": PERSON, "approval": APPROVER, "facts": no_fact},
            )
        add(
            f"advance to {to} with no facts",
            {"phase": phase, "status": "active"},
            {"action": "advance", "to": to, "actor": PERSON, "approval": APPROVER},
        )
        for status in ("paused", "failed"):
            add(
                f"advance to {to} when {status}",
                {"phase": phase, "status": status},
                {"action": "advance", "to": to, "actor": PERSON, "approval": APPROVER, "facts": GOOD_FACTS},
            )
    # Approvals.
    for phase, to in (("reads_ramping", "cut_over"), ("soaking", "cleanup_merged")):
        add(
            f"advance to {to} with no approval",
            {"phase": phase, "status": "active"},
            {"action": "advance", "to": to, "actor": PERSON, "facts": GOOD_FACTS},
        )
        add(
            f"advance to {to} with an approval by the actor",
            {"phase": phase, "status": "active"},
            {"action": "advance", "to": to, "actor": PERSON, "approval": {"by": "ana"}, "facts": GOOD_FACTS},
        )
    # A policy that asks for less.
    lean = {**POLICY, "fullDiff": False, "shadowReads": False}
    add(
        "advance to reads_ramping with no full diff and no shadow reads in the policy",
        {"phase": "verifying", "status": "active"},
        {
            "action": "advance",
            "to": "reads_ramping",
            "actor": PERSON,
            "facts": {"invariantsPassed": True, "offlineMismatches": 0},
        },
        lean,
    )
    add(
        "advance to reads_ramping with too few shadow samples",
        {"phase": "verifying", "status": "active"},
        {
            "action": "advance",
            "to": "reads_ramping",
            "actor": PERSON,
            "facts": {**GOOD_FACTS, "shadow": {"compared": 999, "mismatches": 0}},
        },
    )
    add(
        "advance to reads_ramping with an offline budget of 2",
        {"phase": "verifying", "status": "active"},
        {"action": "advance", "to": "reads_ramping", "actor": PERSON, "facts": {**GOOD_FACTS, "offlineMismatches": 2}},
        {**POLICY, "offlineBudget": 2},
    )
    add(
        "advance to reads_ramping with zero samples and a minimum of zero",
        {"phase": "verifying", "status": "active"},
        {
            "action": "advance",
            "to": "reads_ramping",
            "actor": PERSON,
            "facts": {**GOOD_FACTS, "shadow": {"compared": 0, "mismatches": 0}},
        },
        {**POLICY, "minSamples": 0},
    )
    # Retreats keep the status. Rollback and the status actions.
    for phase in ALL_PHASES:
        for status in STATUSES:
            for actor in (PERSON, ROBOT):
                for action in ("rollback", "pause", "resume", "fail", "retry"):
                    add(
                        f"{action} in {phase} when {status} by {actor['kind']}",
                        {"phase": phase, "status": status},
                        {"action": action, "actor": actor},
                    )
    for status in ("paused", "failed"):
        add(
            f"retreat from cut_over when {status}",
            {"phase": "cut_over", "status": status},
            {"action": "retreat", "to": "verifying", "actor": ROBOT},
        )
    add("an unknown action", {"phase": "planned", "status": "active"}, {"action": "skip", "actor": PERSON})
    add("an unknown phase", {"phase": "done", "status": "active"}, {"action": "pause", "actor": PERSON})
    add("an unknown status", {"phase": "planned", "status": "asleep"}, {"action": "pause", "actor": PERSON})
    add(
        "an unknown target",
        {"phase": "planned", "status": "active"},
        {"action": "advance", "to": "done", "actor": PERSON, "facts": GOOD_FACTS},
    )
    return cases


def behaviour(phase: str, status: str, variant: str | None) -> dict[str, Any]:
    if phase in ("planned", "expanded", "rolled_back"):
        write, authority, read = "old", "old", "old"
    elif phase in ("dual_writing", "backfilling", "backfilled"):
        write, authority, read = "both", "old", "old"
    elif phase == "verifying":
        write, authority = "both", "old"
        read = "shadow" if variant in ("shadow", "new") else "old"
    elif phase == "reads_ramping":
        write, authority = "both", "old"
        read = variant if variant in ("old", "shadow", "new") else "old"
    elif phase in ("cut_over", "soaking"):
        write, authority = "both", "new"
        read = "new" if variant in ("shadow", "new") else "old"
    else:
        write, authority, read = "new", "new", "new"
    return {
        "write": write,
        "authority": authority,
        "read": read,
        "backfill": phase == "backfilling" and status == "active",
    }


def behaviour_cases() -> list[dict[str, Any]]:
    cases = []
    for phase in ALL_PHASES:
        for status in STATUSES:
            for variant in ("old", "shadow", "new", None, "other"):
                cases.append(
                    {
                        "name": f"{phase}, {status}, variant {variant}",
                        "phase": phase,
                        "status": status,
                        "variant": variant,
                        "expect": behaviour(phase, status, variant),
                    }
                )
    return cases


CAPABILITIES: dict[str, dict[str, Any]] = {
    "postgres": {
        "transactionalDdl": True,
        "triggerSync": True,
        "serverSideTransform": True,
        "partialBatchSuccess": False,
        "asyncApply": False,
        "softDeleteWindowDays": 0,
        "throttle": ["replication_lag", "lock_waits", "load", "observe_guard", "fixed"],
    },
    "mysql": {
        "transactionalDdl": False,
        "triggerSync": True,
        "serverSideTransform": True,
        "partialBatchSuccess": False,
        "asyncApply": False,
        "softDeleteWindowDays": 0,
        "throttle": ["replication_lag", "lock_waits", "load", "observe_guard", "fixed"],
    },
    "sqlite": {
        "transactionalDdl": True,
        "triggerSync": True,
        "serverSideTransform": True,
        "partialBatchSuccess": False,
        "asyncApply": False,
        "softDeleteWindowDays": 0,
        "throttle": ["observe_guard", "fixed"],
    },
    "redis": {
        "transactionalDdl": False,
        "triggerSync": False,
        "serverSideTransform": False,
        "partialBatchSuccess": False,
        "asyncApply": False,
        "softDeleteWindowDays": 0,
        "throttle": ["observe_guard", "fixed"],
    },
    "salesforce": {
        "transactionalDdl": False,
        "triggerSync": True,
        "serverSideTransform": False,
        "partialBatchSuccess": True,
        "asyncApply": True,
        "softDeleteWindowDays": 15,
        "throttle": ["api_allocation", "observe_guard", "fixed"],
    },
}

BASE_PLAN: dict[str, Any] = {
    "id": "split_customer_name",
    "spec": 1,
    "shape": "same_table",
    "adapter": {"migrator": "rails", "store": "postgres"},
    "source": {"table": "customers", "columns": ["name"], "key": "id"},
    "target": {
        "table": "customers",
        "columns": [
            {"name": "first_name", "type": "text", "nullable": True},
            {"name": "last_name", "type": "text", "nullable": True},
        ],
    },
    "transform": {
        "forward": {"hook": "Customers::SplitName"},
        "reverse": {"columns": {"name": "first_name || ' ' || last_name"}},
    },
    "sync": {"mode": "app", "bulkGuard": "patch", "triggerNet": False},
    "backfill": {
        "batch": 1000,
        "runner": "sidekiq",
        "throttle": ["replication_lag", "lock_waits", "observe_guard", "fixed"],
    },
    "verify": {
        "invariants": ["first_name IS NOT NULL OR name IS NULL"],
        "fullDiff": True,
        "shadowReads": {"ramp": [1, 10, 50, 100]},
        "mismatchBudget": {"offline": 0},
    },
    "flag": "migrate.split_customer_name",
    "owner": "team-billing",
    "deadline": "2027-02-01",
}


def merged(base: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
    out = json.loads(json.dumps(base))
    for key, value in patch.items():
        if key in ("forward", "reverse"):
            out[key] = value  # A transform is one form or the other: replace it.
        elif isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = merged(out[key], value)
        elif value is None:
            out.pop(key, None)
        else:
            out[key] = value
    return out


def plan_cases() -> list[dict[str, Any]]:
    expr_forward = {"columns": {"first_name": "split_part(name, ' ', 1)", "last_name": "split_part(name, ' ', 2)"}}
    move = merged(
        BASE_PLAN,
        {
            "id": "move_bio",
            "shape": "move_field",
            "source": {"table": "users", "columns": ["bio"]},
            "target": {"table": "profiles", "columns": [{"name": "bio", "type": "text"}], "joinKey": "user_id"},
            "transform": {"forward": {"columns": {"bio": "bio"}}, "reverse": {"columns": {"bio": "bio"}}},
        },
    )
    cross = merged(
        BASE_PLAN,
        {
            "id": "reports_to_db",
            "shape": "cross_store",
            "source": {"store": "redis", "table": "reports", "columns": ["payload"]},
            "target": {"table": "case_reports", "columns": [{"name": "payload", "type": "json"}]},
            "transform": {"forward": {"hook": "Reports.load"}, "reverse": {"hook": "Reports.dump"}},
            "backfill": {"throttle": ["observe_guard", "fixed"]},
        },
    )
    rows: list[tuple[str, dict[str, Any], list[str]]] = [
        ("the example plan", BASE_PLAN, []),
        ("expressions in both directions", merged(BASE_PLAN, {"transform": {"forward": expr_forward}}), []),
        (
            "expressions with trigger sync",
            merged(BASE_PLAN, {"transform": {"forward": expr_forward}, "sync": {"mode": "trigger"}}),
            [],
        ),
        ("a plan with only the required fields", {k: BASE_PLAN[k] for k in ("id", "spec", "shape", "adapter", "source", "target", "transform", "flag", "owner")}, []),
        ("a move to another table", move, []),
        ("a move with no join key", merged(move, {"target": {"joinKey": None}}), ["join_key"]),
        ("a move to the same table", merged(move, {"target": {"table": "users"}}), ["shape_table"]),
        ("a same-table plan with another target table", merged(BASE_PLAN, {"target": {"table": "people"}}), ["shape_table"]),
        ("a table rewrite", merged(move, {"shape": "table_rewrite", "target": {"joinKey": None}}), []),
        ("a cross-store plan", cross, []),
        ("a cross-store plan with one store", merged(cross, {"source": {"store": "postgres"}}), ["shape_store"]),
        ("a same-table plan with two stores", merged(BASE_PLAN, {"target": {"store": "mysql"}}), ["shape_store"]),
        ("a cross-store plan with trigger sync", merged(cross, {"sync": {"mode": "trigger"}}), ["hook_trigger", "trigger_unsupported"]),
        (
            "a target column that is a source column",
            merged(
                BASE_PLAN,
                {"target": {"columns": [{"name": "name", "type": "text"}]}, "transform": {"forward": {"hook": "X"}}},
            ),
            ["column_collision"],
        ),
        (
            "a target column two times",
            merged(
                BASE_PLAN,
                {"target": {"columns": [{"name": "first_name", "type": "text"}, {"name": "first_name", "type": "text"}]}},
            ),
            ["column_duplicate"],
        ),
        (
            "forward expressions that miss a column",
            merged(BASE_PLAN, {"transform": {"forward": {"columns": {"first_name": "name"}}}}),
            ["forward_columns"],
        ),
        (
            "reverse expressions for an unknown column",
            merged(BASE_PLAN, {"transform": {"reverse": {"columns": {"full_name": "first_name"}}}}),
            ["reverse_columns"],
        ),
        ("a hook with trigger sync", merged(BASE_PLAN, {"sync": {"mode": "trigger"}}), ["hook_trigger"]),
        ("a hook with a trigger net", merged(BASE_PLAN, {"sync": {"triggerNet": True}}), ["hook_trigger"]),
        (
            "a ramp that does not go up",
            merged(BASE_PLAN, {"verify": {"shadowReads": {"ramp": [10, 5, 100]}}}),
            ["ramp_order"],
        ),
        (
            "a ramp that does not end at 100",
            merged(BASE_PLAN, {"verify": {"shadowReads": {"ramp": [1, 50]}}}),
            ["ramp_order"],
        ),
        ("a batch under the minimum", merged(BASE_PLAN, {"backfill": {"batch": 50, "minBatch": 100}}), ["batch_bounds"]),
        ("a batch over the maximum", merged(BASE_PLAN, {"backfill": {"batch": 5000, "maxBatch": 1000}}), ["batch_bounds"]),
        (
            "a throttle that the store does not have",
            merged(BASE_PLAN, {"adapter": {"store": "sqlite"}}),
            ["throttle_unsupported"],
        ),
        (
            "an API throttle on PostgreSQL",
            merged(BASE_PLAN, {"backfill": {"throttle": ["api_allocation"]}}),
            ["throttle_unsupported"],
        ),
        (
            "two errors",
            merged(BASE_PLAN, {"sync": {"mode": "trigger"}, "verify": {"shadowReads": {"ramp": [100, 100]}}}),
            ["hook_trigger", "ramp_order"],
        ),
    ]
    return [{"name": name, "plan": plan, "expect": codes} for name, plan, codes in rows]


DEFAULT_CONFIG = {
    "batch": 1000,
    "minBatch": 100,
    "maxBatch": 10000,
    "targetBatchMs": 1000,
    "sleepMs": 100,
    "backoffMs": 5000,
    "throttle": ["fixed"],
    "limits": {"replicationLagMs": 5000, "lockWaits": 0, "load": 0.8, "apiRemaining": 0.2},
}


def config_cases() -> list[dict[str, Any]]:
    return [
        {"name": "no backfill section", "plan": merged(BASE_PLAN, {"backfill": None}), "expect": DEFAULT_CONFIG},
        {
            "name": "the example plan",
            "plan": BASE_PLAN,
            "expect": {**DEFAULT_CONFIG, "throttle": ["replication_lag", "lock_waits", "observe_guard", "fixed"]},
        },
        {
            "name": "a small batch lowers the minimum",
            "plan": merged(BASE_PLAN, {"backfill": {"batch": 20, "throttle": None}}),
            "expect": {**DEFAULT_CONFIG, "batch": 20, "minBatch": 20},
        },
        {
            "name": "a large batch raises the maximum",
            "plan": merged(BASE_PLAN, {"backfill": {"batch": 50000, "throttle": None}}),
            "expect": {**DEFAULT_CONFIG, "batch": 50000, "maxBatch": 50000},
        },
        {
            "name": "one limit",
            "plan": merged(BASE_PLAN, {"backfill": {"limits": {"load": 0.5}, "sleepMs": 0, "throttle": None}}),
            "expect": {**DEFAULT_CONFIG, "sleepMs": 0, "limits": {**DEFAULT_CONFIG["limits"], "load": 0.5}},
        },
    ]


def policy_cases() -> list[dict[str, Any]]:
    default = {"fullDiff": False, "shadowReads": False, "minSamples": 0, "offlineBudget": 0, "shadowRate": 0, "soakHours": 24}
    return [
        {"name": "no verify section", "plan": merged(BASE_PLAN, {"verify": None}), "expect": default},
        {
            "name": "the example plan",
            "plan": BASE_PLAN,
            "expect": {**default, "fullDiff": True, "shadowReads": True, "minSamples": 1000},
        },
        {
            "name": "each field",
            "plan": merged(
                BASE_PLAN,
                {
                    "verify": {
                        "shadowReads": {"minSamples": 50},
                        "mismatchBudget": {"offline": 3, "shadowRate": 0.01},
                        "soakHours": 0,
                    }
                },
            ),
            "expect": {
                "fullDiff": True,
                "shadowReads": True,
                "minSamples": 50,
                "offlineBudget": 3,
                "shadowRate": 0.01,
                "soakHours": 0,
            },
        },
    ]


def next_batch(job: dict[str, Any], config: dict[str, Any], signals: dict[str, Any]) -> dict[str, Any]:
    throttle = config["throttle"]
    limits = config["limits"]
    if "observe_guard" in throttle and signals.get("observeGuard") == "harm":
        return {"action": "pause", "reason": "observe_guard"}
    checks = [
        ("replication_lag", "replicationLagMs", lambda v: v > limits["replicationLagMs"]),
        ("lock_waits", "lockWaits", lambda v: v > limits["lockWaits"]),
        ("load", "load", lambda v: v > limits["load"]),
        ("api_allocation", "apiRemaining", lambda v: v < limits["apiRemaining"]),
    ]
    for name, key, over in checks:
        value = signals.get(key)
        if name in throttle and value is not None and over(value):
            return {"action": "wait", "reason": name, "sleepMs": config["backoffMs"]}
    size = job["batchSize"]
    last = signals.get("lastBatchMs")
    if last is not None:
        if last > config["targetBatchMs"]:
            size = max(config["minBatch"], size // 2)
        elif last * 2 < config["targetBatchMs"]:
            size = min(config["maxBatch"], size * 3 // 2)
    return {"action": "run", "batchSize": size, "sleepMs": config["sleepMs"] if "fixed" in throttle else 0}


def backfill_cases() -> list[dict[str, Any]]:
    every = {**DEFAULT_CONFIG, "throttle": ["replication_lag", "lock_waits", "load", "observe_guard", "api_allocation", "fixed"]}
    rows: list[tuple[str, dict[str, Any], dict[str, Any], dict[str, Any]]] = [
        ("no signals", {"batchSize": 1000}, DEFAULT_CONFIG, {}),
        ("no fixed throttle", {"batchSize": 1000}, {**DEFAULT_CONFIG, "throttle": []}, {}),
        ("a slow batch", {"batchSize": 1000}, DEFAULT_CONFIG, {"lastBatchMs": 1001}),
        ("a batch at the target", {"batchSize": 1000}, DEFAULT_CONFIG, {"lastBatchMs": 1000}),
        ("a fast batch", {"batchSize": 1000}, DEFAULT_CONFIG, {"lastBatchMs": 499}),
        ("a batch at half the target", {"batchSize": 1000}, DEFAULT_CONFIG, {"lastBatchMs": 500}),
        ("a slow batch at the minimum", {"batchSize": 150}, DEFAULT_CONFIG, {"lastBatchMs": 3000}),
        ("a fast batch at the maximum", {"batchSize": 9000}, DEFAULT_CONFIG, {"lastBatchMs": 10}),
        ("a fast batch with an odd size", {"batchSize": 333}, DEFAULT_CONFIG, {"lastBatchMs": 10}),
        ("a slow batch with an odd size", {"batchSize": 333}, DEFAULT_CONFIG, {"lastBatchMs": 5000}),
        ("a harmful guard", {"batchSize": 1000}, every, {"observeGuard": "harm", "replicationLagMs": 99999}),
        ("a harmful guard that the plan does not use", {"batchSize": 1000}, DEFAULT_CONFIG, {"observeGuard": "harm"}),
        ("a guard that is ok", {"batchSize": 1000}, every, {"observeGuard": "ok"}),
        ("replication lag over the limit", {"batchSize": 1000}, every, {"replicationLagMs": 5001}),
        ("replication lag at the limit", {"batchSize": 1000}, every, {"replicationLagMs": 5000}),
        ("replication lag that the plan does not use", {"batchSize": 1000}, DEFAULT_CONFIG, {"replicationLagMs": 60000}),
        ("a null signal", {"batchSize": 1000}, every, {"replicationLagMs": None, "load": None}),
        ("lock waits", {"batchSize": 1000}, every, {"lockWaits": 1}),
        ("load over the limit", {"batchSize": 1000}, every, {"load": 0.81}),
        ("load at the limit", {"batchSize": 1000}, every, {"load": 0.8}),
        ("a low API allocation", {"batchSize": 1000}, every, {"apiRemaining": 0.19}),
        ("an API allocation at the limit", {"batchSize": 1000}, every, {"apiRemaining": 0.2}),
        ("lag comes before load", {"batchSize": 1000}, every, {"load": 0.99, "replicationLagMs": 9000, "lockWaits": 4}),
        ("a wait ignores the batch time", {"batchSize": 1000}, every, {"load": 0.99, "lastBatchMs": 10}),
    ]
    return [
        {"name": name, "job": job, "config": config, "signals": signals, "expect": next_batch(job, config, signals)}
        for name, job, config, signals in rows
    ]


def compare_cases() -> list[dict[str, Any]]:
    # The expected results are literals. This tool has no compare function.
    rows: list[tuple[str, Any, Any, dict[str, Any], bool]] = [
        ("equal strings", "a", "a", {}, True),
        ("different strings", "a", "b", {}, False),
        ("null and null", None, None, {}, True),
        ("null and an empty string", None, "", {}, False),
        ("null and an empty string, emptyIsNull", None, "", {"emptyIsNull": True}, True),
        ("null and spaces, emptyIsNull only", None, "  ", {"emptyIsNull": True}, False),
        ("null and spaces, trim and emptyIsNull", None, "  ", {"trim": True, "emptyIsNull": True}, True),
        ("spaces at the ends", " a\t", "a", {}, False),
        ("spaces at the ends, trim", " a\t\n", "a", {"trim": True}, True),
        ("spaces in the middle, trim", "a  b", "a b", {"trim": True}, False),
        ("a no-break space, trim", "\u00a0a", "a", {"trim": True}, False),
        ("case", "Ana", "ana", {}, False),
        ("case, caseInsensitive", "Ana", "ana", {"caseInsensitive": True}, True),
        ("a letter that is not ASCII, caseInsensitive", "É", "é", {"caseInsensitive": True}, False),
        ("an integer and a float", 1, 1.0, {}, True),
        ("a number and a string", 1, "1", {}, False),
        ("a number and a string, numericStrings", 1, "1", {"numericStrings": True}, True),
        ("a decimal string, numericStrings", "10.50", 10.5, {"numericStrings": True}, True),
        ("a string that is not a number, numericStrings", "1e3", 1000, {"numericStrings": True}, False),
        ("a negative string, numericStrings", "-2", -2, {"numericStrings": True}, True),
        ("true and 1", True, 1, {}, False),
        ("false and 0", False, 0, {}, False),
        ("false and null", False, None, {}, False),
        ("true and the string true", True, "true", {}, False),
        ("numbers that differ", 1.25, 1.26, {}, False),
        ("numbers within the scale", 1.251, 1.254, {"numericScale": 2}, True),
        ("numbers outside the scale", 1.25, 1.26, {"numericScale": 2}, False),
        ("numbers at scale 0", 10.2, 10.4, {"numericScale": 0}, True),
        ("numbers at scale 0 that differ", 10, 11, {"numericScale": 0}, False),
        ("timestamps with different precision", "2026-12-11T10:00:00.123456Z", "2026-12-11T10:00:00.123Z", {}, False),
        (
            "timestamps with different precision, ms",
            "2026-12-11T10:00:00.123456Z",
            "2026-12-11T10:00:00.123Z",
            {"timestampPrecision": "ms"},
            True,
        ),
        (
            "timestamps with different precision, us",
            "2026-12-11T10:00:00.123456Z",
            "2026-12-11T10:00:00.123Z",
            {"timestampPrecision": "us"},
            False,
        ),
        (
            "a timestamp with a space and no zone, s",
            "2026-12-11 10:00:00",
            "2026-12-11T10:00:00.999Z",
            {"timestampPrecision": "s"},
            True,
        ),
        (
            "a timestamp with a +00:00 zone, ms",
            "2026-12-11T10:00:00+00:00",
            "2026-12-11T10:00:00.000Z",
            {"timestampPrecision": "ms"},
            True,
        ),
        (
            "a timestamp with another zone, ms",
            "2026-12-11T10:00:00+02:00",
            "2026-12-11T08:00:00Z",
            {"timestampPrecision": "ms"},
            False,
        ),
        ("a date is not a timestamp", "2026-12-11", "2026-12-11T00:00:00Z", {"timestampPrecision": "s"}, False),
        ("arrays", [1, "a", None], [1, "a", None], {}, True),
        ("arrays in another order", [1, 2], [2, 1], {}, False),
        ("arrays with another length", [1], [1, 1], {}, False),
        ("an array and null", [], None, {}, False),
        ("objects with another key order", {"a": 1, "b": [1, 2]}, {"b": [1, 2], "a": 1}, {}, True),
        ("objects with another key", {"a": 1}, {"b": 1}, {}, False),
        ("an object with one more key", {"a": 1}, {"a": 1, "b": None}, {}, False),
        ("an object and an array", {}, [], {}, False),
        ("rules inside an object", {"n": " Ana "}, {"n": "ana"}, {"trim": True, "caseInsensitive": True}, True),
        ("rules inside an array", ["", 2.001], [None, 2.004], {"emptyIsNull": True, "numericScale": 2}, True),
        ("every string rule", "  12.0 ", 12, {"trim": True, "numericStrings": True}, True),
    ]
    return [
        {"name": name, "expected": expected, "actual": actual, "rules": rules, "match": match}
        for name, expected, actual, rules, match in rows
    ]


def write(name: str, description: str, body: dict[str, Any]) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    doc = {"description": description, "specVersion": 1, **body}
    text = json.dumps(doc, indent=2, ensure_ascii=False)
    if name in ("transitions", "behaviour"):
        # One case on each line: these two files hold a full matrix.
        cases = doc.pop("cases")
        head = json.dumps(doc, indent=2, ensure_ascii=False)[:-2]
        lines = ",\n".join("    " + json.dumps(case, ensure_ascii=False) for case in cases)
        text = f'{head},\n  "cases": [\n{lines}\n  ]\n}}'
    (OUT / f"{name}.json").write_text(text + "\n", encoding="utf-8")


def main() -> None:
    write(
        "phases",
        "The phases in order, the gates of each forward edge, and the edges back.",
        {
            "phases": PHASES,
            "terminal": sorted(TERMINAL),
            "statuses": STATUSES,
            "gates": GATES,
            "automationOk": sorted(AUTOMATION_OK),
            "approval": sorted(APPROVAL),
            "retreats": RETREATS,
            "rollbackFrom": [phase for phase in PHASES if phase in ROLLBACK_FROM],
        },
    )
    write(
        "transitions",
        "transition(state, request, policy) gives expect. A request with facts \"good\" uses "
        "the facts of this file. A case with no policy uses the policy of this file.",
        {"policy": POLICY, "facts": GOOD_FACTS, "cases": transition_cases()},
    )
    write("behaviour", "behaviour(phase, status, variant) gives expect.", {"cases": behaviour_cases()})
    write("capabilities", "The capability flags of each store.", {"stores": CAPABILITIES})
    write(
        "plan",
        "validatePlan(plan) gives the codes in expect, in this order. backfillConfig(plan) and "
        "verifyPolicy(plan) give the defaults.",
        {"cases": plan_cases(), "config": config_cases(), "policy": policy_cases()},
    )
    write("backfill", "nextBatch(job, config, signals) gives expect.", {"cases": backfill_cases()})
    write("compare", "compareValues(expected, actual, rules) gives match.", {"cases": compare_cases()})


if __name__ == "__main__":
    main()
