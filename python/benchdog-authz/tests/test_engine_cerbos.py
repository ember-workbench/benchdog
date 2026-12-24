import sys
from typing import Any

import pytest

from benchdog_authz import UnsupportedPlanError
from benchdog_authz.cel import cel_condition
from benchdog_authz.engines._http import JsonHttp
from benchdog_authz.engines.cerbos import (
    CerbosEngine,
    action_of,
    cerbos_policies,
    condition_cel,
    condition_from_plan,
    plan_node,
    ref_cel,
)

POLICY: Any = {
    "roles": {"viewer": {"permissions": ["invoice.read"]}, "admin": {"permissions": ["*"]}},
    "rules": [
        {
            "name": "big",
            "effect": "deny",
            "permissions": ["invoice.*"],
            "when": {"gt": [{"ref": "resource.attributes.amount"}, 10000]},
        },
        {
            "name": "own",
            "effect": "allow",
            "permissions": ["invoice.read"],
            "when": {"eq": [{"ref": "resource.attributes.ownerId"}, {"ref": "principal.id"}]},
        },
    ],
}

# Plan nodes in the shape of the Cerbos clients.
Node = dict[str, Any]


def op(operator: str, *operands: Node) -> Node:
    return {"operator": operator, "operands": list(operands)}


def name(n: str) -> Node:
    return {"name": n}


def val(value: Any) -> Node:
    return {"value": value}


def attr(k: str) -> Node:
    x = name(f"request.resource.attr.{k}")
    return op("if", op("has", x), x, val(None))


def is_type(x: Node, t: str) -> Node:
    return op("eq", op("type", x), name(t))


def test_action_of_writes_a_permission_pattern_as_a_cerbos_action() -> None:
    assert action_of("invoice.read") == "invoice:read"
    assert action_of("invoice.*") == "invoice:*"
    assert action_of("*") == "*"


def test_the_decision_policy_is_one_resource_policy_for_all_kinds() -> None:
    doc, _ = cerbos_policies(POLICY, resource_kind="benchdog")
    assert doc["apiVersion"] == "api.cerbos.dev/v1"
    assert doc["resourcePolicy"]["resource"] == "benchdog"
    assert doc["resourcePolicy"]["version"] == "default"


def test_the_decision_policy_has_a_rule_for_each_role_the_permissions_and_each_rule() -> None:
    doc, _ = cerbos_policies(POLICY)
    rules = doc["resourcePolicy"]["rules"]
    assert [[r["effect"], r["roles"], r["actions"]] for r in rules] == [
        ["EFFECT_ALLOW", ["admin"], ["*"]],
        ["EFFECT_ALLOW", ["viewer"], ["invoice:read"]],
        ["EFFECT_ALLOW", ["*"], ["*"]],
        ["EFFECT_DENY", ["*"], ["invoice:*"]],
        ["EFFECT_ALLOW", ["*"], ["invoice:read"]],
    ]


def test_the_explain_policy_has_one_rule_with_an_output() -> None:
    _, explain = cerbos_policies(POLICY)
    assert explain["resourcePolicy"]["resource"] == "benchdog_explain"
    rules = explain["resourcePolicy"]["rules"]
    assert len(rules) == 1
    output = rules[0]["output"]["when"]["ruleActivated"]
    assert '"deny": [' in output
    assert '? "big" : ""' in output


def test_a_role_name_that_the_adapter_uses_raises() -> None:
    with pytest.raises(ValueError, match="benchdog:principal"):
        cerbos_policies({"roles": {"benchdog:principal": {"permissions": []}}, "rules": []})


def test_condition_cel_reads_a_missing_value_as_null() -> None:
    assert (
        condition_cel({"eq": [{"ref": "resource.attributes.label"}, None]})
        == "((has(R.attr.label) ? R.attr.label : null) == null)"
    )


def test_condition_cel_compares_only_numbers() -> None:
    assert (
        "type((has(P.attr.bd_context.hour) ? P.attr.bd_context.hour : null)) == double"
        in condition_cel({"lt": [{"ref": "context.hour"}, 17]})
    )


def test_condition_cel_computes_a_condition_of_two_literals_now() -> None:
    assert condition_cel({"eq": ["10", 10]}) == "false"
    assert condition_cel({"lt": ["a", 1]}) == "false"
    assert condition_cel({"in": [{"ref": "principal.id"}, "a"]}) == "false"


def test_condition_cel_reads_the_ids_and_the_tenants() -> None:
    assert condition_cel({"eq": [{"ref": "principal.id"}, {"ref": "resource.id"}]}) == (
        "(P.id == (R.attr.bd_has_id == true ? R.id : null))"
    )
    assert condition_cel({"ne": [{"ref": "resource.tenant"}, "t1"]}) == (
        '((has(R.attr.bd_tenant) ? R.attr.bd_tenant : null) != "t1")'
    )


def test_condition_cel_writes_and_or_not_and_in() -> None:
    c: Any = {
        "and": [
            {"or": [True, {"not": {"in": [{"ref": "principal.id"}, ["a", "b"]]}}]},
            {"in": ["a", {"ref": "resource.attributes.tags"}]},
        ]
    }
    tags = "(has(R.attr.tags) ? R.attr.tags : null)"
    assert condition_cel(c) == (
        f'((true || !(P.id in ["a", "b"])) && (type({tags}) == list && "a" in {tags}))'
    )


def test_condition_cel_rejects_an_attribute_name_that_is_not_a_cel_identifier() -> None:
    with pytest.raises(ValueError, match="a-b"):
        condition_cel({"eq": [{"ref": "resource.attributes.a-b"}, 1]})


def test_cel_condition_rejects_an_unknown_operator() -> None:
    with pytest.raises(ValueError, match="like"):
        cel_condition({"like": [{"ref": "principal.id"}, "a"]}, lambda path: path)


def test_the_missing_is_null_pattern_is_a_reference() -> None:
    assert condition_from_plan(op("eq", attr("ownerId"), val("u1"))) == {
        "eq": [{"ref": "resource.attributes.ownerId"}, "u1"]
    }


def test_a_number_guard_next_to_a_comparison_goes_away() -> None:
    x = attr("amount")
    guarded = op(
        "and",
        op("or", op("or", is_type(x, "int"), is_type(x, "uint")), is_type(x, "double")),
        op("gt", x, val(10000)),
    )
    assert condition_from_plan(op("not", guarded)) == {
        "not": {"gt": [{"ref": "resource.attributes.amount"}, 10000]}
    }


def test_the_plan_reads_the_tenant_and_the_id() -> None:
    resource_id = op(
        "if",
        op("eq", name("request.resource.attr.bd_has_id"), val(True)),
        name("request.resource.id"),
        val(None),
    )
    plan = op("and", op("eq", attr("bd_tenant"), val("t1")), op("ne", resource_id, val("x")))
    assert condition_from_plan(plan) == {
        "and": [
            {"eq": [{"ref": "resource.tenant"}, "t1"]},
            {"ne": [{"ref": "resource.id"}, "x"]},
        ]
    }


def test_the_plan_reads_in_with_a_list_guard() -> None:
    tags = attr("tags")
    plan = op("and", is_type(tags, "list"), op("in", val("u1"), tags))
    assert condition_from_plan(plan) == {"in": ["u1", {"ref": "resource.attributes.tags"}]}


def test_the_plan_reads_le_and_ge() -> None:
    plan = op("or", op("le", attr("a"), val(1)), op("ge", attr("b"), val(2)))
    assert condition_from_plan(plan) == {
        "or": [
            {"lte": [{"ref": "resource.attributes.a"}, 1]},
            {"gte": [{"ref": "resource.attributes.b"}, 2]},
        ]
    }


def test_an_operator_that_the_plan_grammar_does_not_have_raises() -> None:
    with pytest.raises(UnsupportedPlanError):
        condition_from_plan(op("startsWith", attr("name"), val("a")))


def test_a_list_guard_with_no_in_raises() -> None:
    with pytest.raises(UnsupportedPlanError):
        condition_from_plan(is_type(attr("tags"), "list"))


def test_plan_node_reads_the_http_shape() -> None:
    http = {
        "expression": {
            "operator": "eq",
            "operands": [{"variable": "request.resource.attr.a"}, {"value": None}],
        }
    }
    assert plan_node(http) == op("eq", name("request.resource.attr.a"), val(None))


def test_ref_cel_reads_each_reference_of_spec_11_3() -> None:
    assert ref_cel("context.hour") == (
        "(has(P.attr.bd_context.hour) ? P.attr.bd_context.hour : null)"
    )
    assert ref_cel("principal.id") == "P.id"
    assert ref_cel("resource.id") == "(R.attr.bd_has_id == true ? R.id : null)"
    assert ref_cel("principal.tenant") == ("(has(P.attr.bd_tenant) ? P.attr.bd_tenant : null)")
    assert ref_cel("principal.attributes.team") == "(has(P.attr.team) ? P.attr.team : null)"


def test_ref_cel_rejects_a_path_that_spec_11_3_does_not_define() -> None:
    for path in ("principal.name", "context.a.b", "resource.attributes", "other.x", "context"):
        with pytest.raises(ValueError, match="is not a reference of SPEC 11"):
            ref_cel(path)


def test_the_plan_reads_the_variables_of_the_resource() -> None:
    assert condition_from_plan(op("eq", name("R.id"), val("a"))) == {
        "eq": [{"ref": "resource.id"}, "a"]
    }
    assert condition_from_plan(op("eq", name("R.attr.team"), val("a"))) == {
        "eq": [{"ref": "resource.attributes.team"}, "a"]
    }
    assert condition_from_plan(op("eq", name("R.attr.bd_tenant"), val("a"))) == {
        "eq": [{"ref": "resource.tenant"}, "a"]
    }


def test_the_plan_rejects_a_variable_that_it_cannot_read() -> None:
    for variable in ("P.id", "R.attr.bd_has_id", "other"):
        with pytest.raises(UnsupportedPlanError, match="the variable"):
            condition_from_plan(op("eq", name(variable), val("a")))


def test_the_plan_reads_a_list_of_scalars_and_rejects_another_value() -> None:
    assert condition_from_plan(op("in", attr("a"), val([1, "b", None, True]))) == {
        "in": [{"ref": "resource.attributes.a"}, [1, "b", None, True]]
    }
    for bad in ({"k": 1}, [[1]]):
        with pytest.raises(UnsupportedPlanError, match="the value"):
            condition_from_plan(op("eq", attr("a"), val(bad)))


def test_a_bool_value_is_a_condition_and_another_value_is_not() -> None:
    assert condition_from_plan(val(True)) is True
    assert condition_from_plan(val(False)) is False
    with pytest.raises(UnsupportedPlanError, match="a value where a condition must be"):
        condition_from_plan(val("x"))
    with pytest.raises(UnsupportedPlanError, match="a value where a condition must be"):
        condition_from_plan(name("int"))


def test_a_node_of_an_unknown_kind_raises() -> None:
    with pytest.raises(UnsupportedPlanError, match="an unknown node"):
        condition_from_plan({})


def test_a_conditional_value_that_is_not_missing_is_null_raises() -> None:
    x = name("R.attr.a")
    for node in (
        op("if", op("has", x), x, val(1)),
        op("if", op("eq", x, val(1)), x, val(None)),
        op("if", op("has", x), op("not", val(True)), val(None)),
    ):
        with pytest.raises(UnsupportedPlanError, match="a conditional value"):
            condition_from_plan(op("eq", node, val(1)))


def test_or_of_guards_of_different_values_is_an_or_of_conditions() -> None:
    plan = op("or", is_type(attr("a"), "int"), is_type(attr("b"), "double"))
    a = {"ref": "resource.attributes.a"}
    b = {"ref": "resource.attributes.b"}
    assert condition_from_plan(plan) == {
        "or": [{"or": [{"lt": [a, 0]}, {"gte": [a, 0]}]}, {"or": [{"lt": [b, 0]}, {"gte": [b, 0]}]}]
    }


def test_or_of_list_guards_of_one_value_is_a_list_guard() -> None:
    tags = attr("tags")
    plan = op("and", op("or", is_type(tags, "list")), op("in", val("u1"), tags))
    assert condition_from_plan(plan) == {"in": ["u1", {"ref": "resource.attributes.tags"}]}


def test_not_and_type_of_a_condition() -> None:
    assert condition_from_plan(op("not", val(True))) is False
    with pytest.raises(UnsupportedPlanError, match="a condition where a value must be"):
        condition_from_plan(op("eq", op("type", op("eq", attr("a"), val(1))), name("string")))


def test_a_comparison_of_a_type_with_a_name_other_than_a_number_or_a_list_raises() -> None:
    with pytest.raises(UnsupportedPlanError, match="a condition where a value must be"):
        condition_from_plan(is_type(attr("a"), "string"))
    with pytest.raises(UnsupportedPlanError, match="a condition where a value must be"):
        condition_from_plan(op("ne", op("type", attr("a")), name("int")))


def test_the_plan_reads_a_comparison_named_with_the_long_form() -> None:
    assert condition_from_plan(op("lt", attr("a"), val(1))) == {
        "lt": [{"ref": "resource.attributes.a"}, 1]
    }
    assert condition_from_plan(op("gte", attr("a"), val(1))) == {
        "gte": [{"ref": "resource.attributes.a"}, 1]
    }
    assert condition_from_plan(op("lte", attr("a"), val(1))) == {
        "lte": [{"ref": "resource.attributes.a"}, 1]
    }
    assert condition_from_plan(op("gt", attr("a"), val(1))) == {
        "gt": [{"ref": "resource.attributes.a"}, 1]
    }


def test_plan_node_reads_each_node_kind_and_rejects_another() -> None:
    assert plan_node({"expression": {"variable": "x"}}) == {"name": "x"}
    assert plan_node({"value": 3}) == {"value": 3}
    assert plan_node({"operator": "and"}) == {"operator": "and", "operands": []}
    with pytest.raises(UnsupportedPlanError, match="the node"):
        plan_node({"other": 1})


class FakeHttp(JsonHttp):
    """Answers each ``post`` with the next scripted response, and keeps the requests."""

    def __init__(self, *responses: Any) -> None:
        super().__init__("Cerbos", "http://cerbos.invalid")
        self.responses = list(responses)
        self.requests: list[tuple[str, Any]] = []

    def post(self, path: str, payload: Any) -> Any:
        self.requests.append((path, payload))
        return self.responses.pop(0)


PRINCIPAL: Any = {
    "id": "u1",
    "kind": "user",
    "roles": ["viewer"],
    "tenant": "t1",
    "attributes": {"team": "a"},
}
RESOURCE: Any = {"kind": "invoice", "id": "i1", "tenant": "t1", "attributes": {"amount": 1}}


def engine_with(*responses: Any) -> tuple[CerbosEngine, FakeHttp]:
    engine = CerbosEngine()
    fake = FakeHttp(*responses)
    engine._http = fake
    return engine, fake


def check_response(effect: str, explain: Any, error: str | None = None) -> dict[str, Any]:
    output: dict[str, Any] = {"action": "explain", "val": explain}
    if error:
        output["error"] = error
    return {
        "results": [
            {"actions": {"invoice:read": effect}},
            {"outputs": [output]},
        ]
    }


NAMES: dict[str, list[str]] = {"deny": [], "role": ["viewer"], "permission": [], "allow": []}


def test_check_sends_the_principal_and_the_resource_and_reads_the_explain_output() -> None:
    engine, fake = engine_with(check_response("EFFECT_ALLOW", NAMES))
    decision = engine.check(PRINCIPAL, "read", RESOURCE, {"hour": 9})
    assert decision == {"allow": True, "reason": "ALLOW", "policy": "role:viewer"}
    path, payload = fake.requests[0]
    assert path == "/api/check/resources"
    assert payload["principal"]["attr"]["bd_context"] == {"hour": 9}
    assert payload["principal"]["attr"]["bd_permission"] == "invoice.read"
    assert payload["principal"]["attr"]["bd_tenant"] == "t1"
    assert payload["principal"]["roles"] == ["viewer", "benchdog:principal"]
    assert payload["resources"][0]["resource"]["attr"]["bd_has_id"] is True
    assert payload["resources"][1]["resource"]["kind"] == "benchdog_explain"


def test_check_denies_when_cerbos_does_not_allow() -> None:
    engine, _ = engine_with(check_response("EFFECT_DENY", {**NAMES, "deny": ["z", "big"]}))
    assert engine.check(PRINCIPAL, "read", RESOURCE) == {
        "allow": False,
        "reason": "DENY",
        "policy": "rule:big",
    }
    engine, _ = engine_with(check_response("EFFECT_DENY", NAMES))
    assert engine.check(PRINCIPAL, "read", RESOURCE) == {"allow": False, "reason": "NO_MATCH"}


def test_check_gives_the_first_name_of_the_first_step_that_has_one() -> None:
    engine, _ = engine_with(
        check_response("EFFECT_ALLOW", {**NAMES, "role": [], "allow": ["b", "a"]})
    )
    assert engine.check(PRINCIPAL, "read", RESOURCE)["policy"] == "rule:a"
    engine, _ = engine_with(
        check_response("EFFECT_ALLOW", {**NAMES, "role": [], "permission": ["p"]})
    )
    assert engine.check(PRINCIPAL, "read", RESOURCE)["policy"] == "permission:p"


def test_check_raises_when_the_two_policies_do_not_agree() -> None:
    engine, _ = engine_with(check_response("EFFECT_ALLOW", {**NAMES, "deny": ["x"]}))
    with pytest.raises(RuntimeError, match="do not agree"):
        engine.check(PRINCIPAL, "read", RESOURCE)
    engine, _ = engine_with(check_response("EFFECT_ALLOW", {k: [] for k in NAMES}))
    with pytest.raises(RuntimeError, match="do not agree"):
        engine.check(PRINCIPAL, "read", RESOURCE)


def test_check_raises_when_there_is_no_explain_output() -> None:
    cases: list[Any] = [
        {"results": []},
        {"results": [{"actions": {}}]},
        {"results": [{"actions": {}}, {"outputs": []}]},
        {"results": [{"actions": {}}, {"outputs": [{"action": "explain", "val": "x"}]}]},
        check_response("EFFECT_ALLOW", NAMES, error="boom"),
    ]
    for response in cases:
        engine, _ = engine_with(response)
        with pytest.raises(RuntimeError, match="no explain output for benchdog_explain"):
            engine.check(PRINCIPAL, "read", RESOURCE)
    engine, _ = engine_with(check_response("EFFECT_ALLOW", NAMES, error="boom"))
    with pytest.raises(RuntimeError, match="boom"):
        engine.check(PRINCIPAL, "read", RESOURCE)


def test_check_rejects_an_attribute_that_the_adapter_uses() -> None:
    engine, _ = engine_with()
    bad_principal: Any = {**PRINCIPAL, "attributes": {"bd_context": 1}}
    bad_resource: Any = {**RESOURCE, "attributes": {"bd_tenant": 1}}
    with pytest.raises(ValueError, match='principal attribute "bd_context"'):
        engine.check(bad_principal, "read", RESOURCE)
    with pytest.raises(ValueError, match='resource attribute "bd_tenant"'):
        engine.check(PRINCIPAL, "read", bad_resource)


def test_check_many_checks_each_item() -> None:
    engine, fake = engine_with(
        check_response("EFFECT_ALLOW", NAMES), check_response("EFFECT_DENY", NAMES)
    )
    got = engine.check_many(
        PRINCIPAL,
        [{"action": "read", "resource": RESOURCE}, {"action": "read", "resource": RESOURCE}],
    )
    assert [d["allow"] for d in got] == [True, False]
    assert len(fake.requests) == 2


def test_plan_reads_the_kind_of_the_filter() -> None:
    always, _ = engine_with({"filter": {"kind": "KIND_ALWAYS_ALLOWED"}})
    assert always.plan(PRINCIPAL, "read", "invoice") == "always"
    never, _ = engine_with({"filter": {"kind": "KIND_ALWAYS_DENIED"}})
    assert never.plan(PRINCIPAL, "read", "invoice") == "never"
    other, _ = engine_with({})
    with pytest.raises(RuntimeError, match="the plan has the kind None"):
        other.plan(PRINCIPAL, "read", "invoice")


def test_plan_translates_a_conditional_filter() -> None:
    engine, fake = engine_with(
        {
            "filter": {
                "kind": "KIND_CONDITIONAL",
                "condition": {
                    "expression": {
                        "operator": "eq",
                        "operands": [{"variable": "R.attr.team"}, {"value": "a"}],
                    }
                },
            }
        }
    )
    assert engine.plan(PRINCIPAL, "read", "invoice") == {
        "condition": {"eq": [{"ref": "resource.attributes.team"}, "a"]}
    }
    assert fake.requests[0][0] == "/api/plan/resources"
    assert fake.requests[0][1]["action"] == "invoice:read"


def test_loaded_is_true_only_when_cerbos_matches_both_policies() -> None:
    def result(kind: str, matched: str | None) -> dict[str, Any]:
        actions = {"a": {"matchedPolicy": matched}} if matched else {}
        return {"resource": {"kind": kind}, "meta": {"actions": actions}}

    good = {
        "results": [
            result("benchdog", "resource.benchdog.vdefault"),
            result("benchdog_explain", "resource.benchdog_explain.vdefault"),
        ]
    }
    engine, _ = engine_with(good)
    assert engine.loaded(PRINCIPAL) is True
    engine, _ = engine_with({"results": [result("benchdog", "NO_MATCH")]})
    assert engine.loaded(PRINCIPAL) is False
    engine, _ = engine_with({"results": [result("benchdog", "resource.benchdog.vdefault")]})
    assert engine.loaded(PRINCIPAL) is False
    engine, _ = engine_with({"results": [result("benchdog", None)]})
    assert engine.loaded(PRINCIPAL) is False


def test_check_raises_when_the_first_result_is_null() -> None:
    explain: Any = {"action": "explain", "val": NAMES}
    for response in (
        {"results": [None, {"outputs": [explain]}]},
        {"results": [None, {"outputs": [{**explain, "error": "boom"}]}]},
    ):
        engine, _ = engine_with(response)
        with pytest.raises(RuntimeError, match="no explain output for benchdog_explain"):
            engine.check(PRINCIPAL, "read", RESOURCE)
    engine, _ = engine_with({"results": [None, {"outputs": [{**explain, "error": "boom"}]}]})
    with pytest.raises(RuntimeError, match="boom"):
        engine.check(PRINCIPAL, "read", RESOURCE)


def _stack_depth() -> int:
    frame: Any = sys._getframe()
    depth = 0
    while frame is not None:
        depth += 1
        frame = frame.f_back
    return depth


def test_condition_from_plan_costs_one_stack_frame_for_each_level() -> None:
    # A list comprehension has a frame of its own before Python 3.12.
    frames = 1 if sys.version_info >= (3, 12) else 2
    levels = 300
    node = val(True)
    for _ in range(levels):
        node = op("not", node)
    limit = sys.getrecursionlimit()
    sys.setrecursionlimit(_stack_depth() + levels * frames + 30)
    try:
        assert condition_from_plan(node) is True
    finally:
        sys.setrecursionlimit(limit)
