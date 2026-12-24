from typing import Any

import pytest

from benchdog_authz import UnsupportedPlanError
from benchdog_authz.engines import openfga
from benchdog_authz.engines._http import JsonHttp
from benchdog_authz.engines.openfga import (
    OpenFgaEngine,
    SyncResult,
    object_id,
    open_fga_model,
    pattern_chain,
    reads_resource,
    ref_cel,
    sync_openfga,
)

POLICY: Any = {
    "roles": {"viewer": {"permissions": ["invoice.read"]}},
    "rules": [
        {
            "name": "freeze",
            "effect": "deny",
            "permissions": ["invoice.*"],
            "when": {"eq": [{"ref": "context.freeze"}, True]},
        },
        {
            "name": "own",
            "effect": "allow",
            "permissions": ["invoice.read"],
            "when": {"eq": [{"ref": "resource.attributes.ownerId"}, {"ref": "principal.id"}]},
        },
    ],
}


def test_object_id_escapes_the_characters_that_openfga_ids_cannot_hold() -> None:
    assert object_id("invoice.*") == "invoice.%2A"
    assert object_id("*") == "%2A"
    assert object_id("a:b#c d%") == "a%3Ab%23c%20d%25"


def test_pattern_chain_links_a_permission_to_each_pattern_that_matches_it() -> None:
    assert pattern_chain("invoice.read") == [
        {
            "user": "permission:invoice.%2A",
            "relation": "parent",
            "object": "permission:invoice.read",
        },
        {"user": "permission:%2A", "relation": "parent", "object": "permission:invoice.%2A"},
    ]
    assert [t["object"] for t in pattern_chain("a.b.c")] == [
        "permission:a.b.c",
        "permission:a.b.%2A",
        "permission:a.%2A",
    ]


def test_ref_cel_reads_a_missing_value_as_null_with_any_key() -> None:
    assert ref_cel("resource.attributes.a-b") == (
        'dyn("a-b" in resource.attributes ? resource.attributes["a-b"] : null)'
    )
    assert ref_cel("context.hour") == 'dyn("hour" in context ? context["hour"] : null)'
    assert ref_cel("principal.tenant") == (
        'dyn("tenant" in principal ? principal["tenant"] : null)'
    )


def test_ref_cel_rejects_a_reference_that_spec_11_3_does_not_define() -> None:
    with pytest.raises(ValueError, match=r"resource\.kind"):
        ref_cel("resource.kind")


def test_reads_resource_is_true_when_a_condition_reads_the_resource() -> None:
    assert reads_resource({"not": {"eq": [{"ref": "resource.id"}, "x"]}}) is True
    assert reads_resource({"eq": [{"ref": "context.freeze"}, True]}) is False
    assert reads_resource(True) is False


def test_the_model_has_a_cel_condition_for_each_rule() -> None:
    model = open_fga_model(POLICY).model
    assert model["schema_version"] == "1.1"
    assert list(model["conditions"]) == ["bd_rule_0", "bd_rule_1"]
    condition = model["conditions"]["bd_rule_0"]
    assert condition["expression"] == (
        '(dyn("freeze" in context ? context["freeze"] : null) == true)'
    )
    assert set(condition["parameters"]) == {"principal", "resource", "context"}


def test_the_model_has_the_four_types() -> None:
    model = open_fga_model(POLICY).model
    assert [t["type"] for t in model["type_definitions"]] == ["user", "role", "rule", "permission"]
    permission = model["type_definitions"][3]
    assert set(permission["relations"]) == {
        "parent",
        "granted",
        "denied",
        "granted_r",
        "denied_r",
        "granted_r_any",
        "denied_r_any",
        "check_granted",
        "check_denied",
    }
    rule = model["type_definitions"][2]
    active = rule["metadata"]["relations"]["active"]["directly_related_user_types"]
    assert active == [
        {"type": "user", "wildcard": {}},
        {"type": "user", "wildcard": {}, "condition": "bd_rule_0"},
        {"type": "user", "wildcard": {}, "condition": "bd_rule_1"},
    ]


def test_the_roles_and_the_rules_are_tuples() -> None:
    tuples = open_fga_model(POLICY).tuples
    assert {
        "user": "role:viewer#assignee",
        "relation": "granted",
        "object": "permission:invoice.read",
    } in tuples
    assert {
        "user": "user:*",
        "relation": "active",
        "object": "rule:0",
        "condition": {"name": "bd_rule_0"},
    } in tuples
    assert {
        "user": "rule:0#active",
        "relation": "denied",
        "object": "permission:invoice.%2A",
    } in tuples


def test_a_rule_that_reads_the_resource_is_on_the_relations_for_the_plan() -> None:
    tuples = open_fga_model(POLICY).tuples
    assert {
        "user": "rule:1#active",
        "relation": "granted_r",
        "object": "permission:invoice.read",
    } in tuples
    assert {
        "user": "rule:1#linked",
        "relation": "granted_r_any",
        "object": "permission:invoice.read",
    } in tuples


class FakeHttp(JsonHttp):
    """Answers each ``post`` with a response that a function gives, and keeps the requests."""

    def __init__(self, *responses: Any) -> None:
        super().__init__("OpenFGA", "http://openfga.invalid")
        self.responses = list(responses)
        self.requests: list[tuple[str, Any]] = []

    def post(self, path: str, payload: Any) -> Any:
        self.requests.append((path, payload))
        return self.responses.pop(0)


def keyed(user: str, relation: str, obj: str, condition: str | None = None) -> dict[str, Any]:
    key: dict[str, Any] = {"user": user, "relation": relation, "object": obj}
    if condition:
        key["condition"] = {"name": condition, "context": {}}
    return {"key": key}


def sync_with(monkeypatch: pytest.MonkeyPatch, fake: FakeHttp) -> SyncResult:
    monkeypatch.setattr(openfga, "_http", lambda url, token, timeout: fake)
    return sync_openfga(POLICY, url="http://x", store_id="s 1", token="t")


def test_sync_writes_the_model_and_all_tuples_to_an_empty_store(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = FakeHttp({"authorization_model_id": "m1"}, {"tuples": []}, {})
    result = sync_with(monkeypatch, fake)
    wanted = open_fga_model(POLICY).tuples
    assert result == SyncResult("m1", len(wanted), 0)
    assert [path for path, _ in fake.requests] == [
        "/stores/s%201/authorization-models",
        "/stores/s%201/read",
        "/stores/s%201/write",
    ]
    assert fake.requests[1][1] == {"page_size": 100}
    assert fake.requests[2][1] == {
        "writes": {"tuple_keys": wanted},
        "authorization_model_id": "m1",
    }


def test_sync_deletes_the_old_policy_tuples_and_keeps_the_grants(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    wanted = open_fga_model(POLICY).tuples
    kept = [
        keyed(t["user"], t["relation"], t["object"], t.get("condition", {}).get("name"))
        for t in wanted
    ]
    old = keyed("user:a", "granted", "permission:old")
    grant = keyed("user:a", "assignee", "tenant:t1")
    fake = FakeHttp(
        {"authorization_model_id": "m2"},
        {"tuples": [*kept[:2], old, grant], "continuation_token": "next"},
        {"tuples": kept[2:]},
        {},
        {},
    )
    result = sync_with(monkeypatch, fake)
    assert result == SyncResult("m2", 0, 1)
    assert fake.requests[1][1] == {"page_size": 100}
    assert fake.requests[2][1] == {"page_size": 100, "continuation_token": "next"}
    assert len(fake.requests) == 4
    assert fake.requests[3][1] == {
        "deletes": {
            "tuple_keys": [{"user": "user:a", "relation": "granted", "object": "permission:old"}]
        },
        "authorization_model_id": "m2",
    }


def test_sync_writes_in_batches_of_100(monkeypatch: pytest.MonkeyPatch) -> None:
    many = [keyed("user:a", "granted", f"permission:p{i}") for i in range(250)]
    fake = FakeHttp({"authorization_model_id": "m3"}, {"tuples": many}, *([{}] * 10))
    result = sync_with(monkeypatch, fake)
    assert result.deleted == 250
    deletes = [p for path, p in fake.requests if path.endswith("/write") and "deletes" in p]
    assert [len(p["deletes"]["tuple_keys"]) for p in deletes] == [100, 100, 50]
    writes = [p for path, p in fake.requests if path.endswith("/write") and "writes" in p]
    assert [len(p["writes"]["tuple_keys"]) for p in writes] == [len(open_fga_model(POLICY).tuples)]


def engine_with(*responses: Any) -> tuple[OpenFgaEngine, FakeHttp]:
    engine = OpenFgaEngine(url="http://x", store_id="s", model_id="m")
    fake = FakeHttp(*responses)
    engine._http = fake
    return engine, fake


PRINCIPAL: Any = {
    "id": "u1",
    "kind": "user",
    "roles": ["viewer"],
    "tenant": "t1",
    "permissions": ["invoice.read"],
    "attributes": {"team": "a"},
}
RESOURCE: Any = {"kind": "invoice", "id": "i1", "tenant": "t1", "attributes": {"amount": 1}}


def test_check_asks_the_denied_relation_first() -> None:
    engine, fake = engine_with({"allowed": True})
    assert engine.check(PRINCIPAL, "read", RESOURCE, {"hour": 9}) == {
        "allow": False,
        "reason": "DENY",
    }
    path, payload = fake.requests[0]
    assert path == "/stores/s/check"
    assert payload["tuple_key"] == {
        "user": "user:u1",
        "relation": "check_denied",
        "object": "permission:invoice.read",
    }
    assert payload["authorization_model_id"] == "m"
    assert payload["context"] == {
        "principal": {"id": "u1", "attributes": {"team": "a"}, "tenant": "t1"},
        "resource": {"attributes": {"amount": 1}, "id": "i1", "tenant": "t1"},
        "context": {"hour": 9},
    }
    contextual = payload["contextual_tuples"]["tuple_keys"]
    assert {"user": "user:u1", "relation": "assignee", "object": "role:viewer"} in contextual
    assert {
        "user": "user:u1",
        "relation": "granted",
        "object": "permission:invoice.read",
    } in contextual


def test_check_allows_or_finds_no_match() -> None:
    engine, fake = engine_with({"allowed": False}, {"allowed": True})
    assert engine.check(PRINCIPAL, "read", RESOURCE) == {"allow": True, "reason": "ALLOW"}
    assert [p["tuple_key"]["relation"] for _, p in fake.requests] == [
        "check_denied",
        "check_granted",
    ]
    engine, _ = engine_with({"allowed": False}, {"allowed": "yes"})
    assert engine.check(PRINCIPAL, "read", RESOURCE) == {"allow": False, "reason": "NO_MATCH"}


def test_check_many_checks_each_item() -> None:
    engine, _ = engine_with({"allowed": False}, {"allowed": True}, {"allowed": True})
    got = engine.check_many(
        PRINCIPAL,
        [{"action": "read", "resource": RESOURCE}, {"action": "read", "resource": RESOURCE}],
    )
    assert [d["allow"] for d in got] == [True, False]


def plan_with(*allowed: bool) -> Any:
    engine, fake = engine_with(*({"allowed": a} for a in allowed))
    try:
        return engine.plan(PRINCIPAL, "read", "invoice")
    finally:
        assert not fake.responses


def test_plan_is_never_when_a_rule_that_does_not_read_the_resource_denies() -> None:
    assert plan_with(True) == "never"


def test_plan_is_never_when_nothing_grants() -> None:
    assert plan_with(False, False, False) == "never"


def test_plan_is_always_when_a_grant_has_no_rule_that_reads_the_resource_to_deny() -> None:
    assert plan_with(False, True, False) == "always"


def test_plan_raises_when_the_resource_attributes_can_change_the_result() -> None:
    with pytest.raises(UnsupportedPlanError, match="depends on resource attributes"):
        plan_with(False, True, True)
    with pytest.raises(UnsupportedPlanError, match="depends on resource attributes"):
        plan_with(False, False, True)


def test_open_fga_model_gives_a_new_this_to_each_model() -> None:
    a = open_fga_model(POLICY).model
    b = open_fga_model(POLICY).model
    a_role = a["type_definitions"][1]["relations"]["assignee"]
    a_rule = a["type_definitions"][2]["relations"]
    b_role = b["type_definitions"][1]["relations"]["assignee"]
    # One model shares one dict. Two models share none.
    assert a_role is a_rule["active"]
    assert a_role is a_rule["linked"]
    assert a_role is not b_role
    a_role["this"]["changed"] = True
    assert b_role == {"this": {}}
    assert open_fga_model(POLICY).model["type_definitions"][1]["relations"]["assignee"] == {
        "this": {}
    }
