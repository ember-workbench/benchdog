import re
import sys
from typing import Any

import pytest

from benchdog_authz import UnsupportedPlanError
from benchdog_authz.engines.opa import compile_rego, condition_from_compile, rego_module

# Terms in the shape of the OPA Compile API (`/v1/compile`).
Term = dict[str, Any]


def v(value: str) -> Term:
    return {"type": "var", "value": value}


def s(value: str) -> Term:
    return {"type": "string", "value": value}


def n(value: float) -> Term:
    return {"type": "number", "value": value}


def ref(*parts: str) -> Term:
    return {"type": "ref", "value": [v(parts[0]), *(s(p) for p in parts[1:])]}


def op(name: str) -> Term:
    head, *rest = name.split(".")
    return {"type": "ref", "value": [v(head), *(s(p) for p in rest)]}


def get(key: str, root: str = "attributes") -> Term:
    obj = (
        ref("input", "resource", "attributes") if root == "attributes" else ref("input", "resource")
    )
    return {"type": "call", "value": [op("object.get"), obj, s(key), {"type": "null", "value": {}}]}


POLICY: Any = {
    "roles": {"viewer": {"permissions": ["invoice.read"]}},
    "rules": [
        {
            "name": "big",
            "effect": "deny",
            "permissions": ["invoice.approve"],
            "when": {"gt": [{"ref": "resource.attributes.amount"}, 10000]},
        }
    ],
}


def test_the_module_declares_the_package_and_the_rego_v1_syntax() -> None:
    module = rego_module(POLICY, "benchdog.authz")
    assert re.search(r"^package benchdog\.authz$", module, re.M)
    assert "import rego.v1" in module


def test_the_module_reads_a_missing_value_as_null() -> None:
    module = rego_module(POLICY, "benchdog.authz")
    assert 'object.get(input.resource.attributes, "amount", null)' in module


def test_the_module_compares_only_numbers() -> None:
    module = rego_module(POLICY, "benchdog.authz")
    assert "bd_gt(a, b) if {" in module
    assert "is_number(a)" in module


def test_the_module_has_the_decision_order() -> None:
    module = rego_module(POLICY, "benchdog.authz")
    assert (
        'decision := {"allow": false, "reason": "DENY", '
        '"policy": concat("", ["rule:", min(bd_deny_hits)])} if {\n\tcount(bd_deny_hits) > 0\n}'
        in module
    )
    assert module.rstrip().endswith('} else := {"allow": false, "reason": "NO_MATCH"}')


def test_each_rule_has_a_rego_rule_for_its_condition() -> None:
    compiled = compile_rego(POLICY, "benchdog.authz")
    assert compiled.when == {"big": "bd_c0"}
    assert "bd_c0 if bd_gt(" in compiled.module
    assert 'bd_when contains "big" if bd_c0' in compiled.module


def test_and_or_and_not_are_rules() -> None:
    policy: Any = {
        "roles": {},
        "rules": [
            {
                "name": "x",
                "effect": "allow",
                "permissions": ["*"],
                "when": {"and": [True, {"or": [False, {"not": True}]}]},
            }
        ],
    }
    module = rego_module(policy, "p")
    assert "bd_c0 if { bd_c1; bd_c2 }" in module
    assert "bd_c2 if bd_c3" in module
    assert "bd_c2 if bd_c4" in module
    assert "bd_c4 if not bd_c5" in module


def test_a_reference_that_spec_11_3_does_not_define_raises() -> None:
    policy: Any = {
        "roles": {},
        "rules": [
            {
                "name": "x",
                "effect": "allow",
                "permissions": ["*"],
                "when": {"eq": [{"ref": "resource.kind"}, "a"]},
            }
        ],
    }
    with pytest.raises(ValueError, match=r"resource\.kind"):
        rego_module(policy, "benchdog.authz")


def test_no_query_is_false_and_an_empty_query_is_true() -> None:
    assert condition_from_compile({"result": {}}) is False
    assert condition_from_compile({"result": {"queries": [[]]}}) is True


def test_object_get_with_a_value_is_an_equality() -> None:
    result = {"result": {"queries": [[{"index": 0, "terms": [*get("ownerId")["value"], s("u1")]}]]}}
    assert condition_from_compile(result) == {"eq": [{"ref": "resource.attributes.ownerId"}, "u1"]}


def test_the_is_number_guard_of_a_comparison_goes_away() -> None:
    result = {
        "result": {
            "queries": [
                [
                    {"index": 0, "terms": [op("is_number"), get("amount")]},
                    {"index": 1, "terms": [op("gt"), get("amount"), n(10000)]},
                ]
            ]
        }
    }
    assert condition_from_compile(result) == {"gt": [{"ref": "resource.attributes.amount"}, 10000]}


def test_an_is_number_guard_with_no_comparison_is_a_number_test() -> None:
    result = {"result": {"queries": [[{"index": 0, "terms": [op("is_number"), get("amount")]}]]}}
    x = {"ref": "resource.attributes.amount"}
    assert condition_from_compile(result) == {"or": [{"lt": [x, 0]}, {"gte": [x, 0]}]}


def test_two_queries_are_or_and_a_negated_support_rule_is_not() -> None:
    result = {
        "result": {
            "queries": [
                [{"index": 0, "terms": [op("eq"), get("tenant", "resource"), s("t1")]}],
                [{"index": 0, "negated": True, "terms": ref("data", "partial", "__not1__")}],
            ],
            "support": [
                {
                    "package": {"path": [v("data"), s("partial")]},
                    "rules": [
                        {
                            "head": {
                                "name": "__not1__",
                                "value": {"type": "boolean", "value": True},
                            },
                            "body": [
                                {"index": 0, "terms": [op("neq"), get("visibility"), s("public")]}
                            ],
                        }
                    ],
                }
            ],
        }
    }
    assert condition_from_compile(result) == {
        "or": [
            {"eq": [{"ref": "resource.tenant"}, "t1"]},
            {"not": {"ne": [{"ref": "resource.attributes.visibility"}, "public"]}},
        ]
    }


def test_a_variable_that_object_get_binds_is_followed() -> None:
    result = {
        "result": {
            "queries": [
                [
                    {"index": 0, "terms": [*get("team")["value"], v("__local0__")]},
                    {
                        "index": 1,
                        "terms": [
                            op("internal.member_2"),
                            v("__local0__"),
                            {"type": "array", "value": [s("a"), s("b")]},
                        ],
                    },
                ]
            ]
        }
    }
    assert condition_from_compile(result) == {
        "in": [{"ref": "resource.attributes.team"}, ["a", "b"]]
    }


def test_a_built_in_that_the_plan_grammar_does_not_have_raises() -> None:
    result = {
        "result": {"queries": [[{"index": 0, "terms": [op("startswith"), get("name"), s("a")]}]]}
    }
    with pytest.raises(UnsupportedPlanError):
        condition_from_compile(result)


def test_a_reference_out_of_the_resource_raises() -> None:
    result = {
        "result": {
            "queries": [
                [{"index": 0, "terms": [op("eq"), ref("input", "resource", "kind"), s("a")]}]
            ]
        }
    }
    with pytest.raises(UnsupportedPlanError, match=r"input\.resource\.kind"):
        condition_from_compile(result)


def query(*exprs: Term | list[Term], negated: bool = False) -> dict[str, Any]:
    """A compile response with one query. Each item is the ``terms`` of one expression."""
    body = [
        {"index": i, "negated": negated, "terms": terms}
        if negated
        else {"index": i, "terms": terms}
        for i, terms in enumerate(exprs)
    ]
    return {"result": {"queries": [body]}}


AMOUNT = {"ref": "resource.attributes.amount"}


def test_a_boolean_term_is_a_constant() -> None:
    assert condition_from_compile(query({"type": "boolean", "value": True})) is True
    assert condition_from_compile(query({"type": "boolean", "value": False})) is False


def test_a_term_that_no_support_rule_names_raises() -> None:
    with pytest.raises(UnsupportedPlanError, match="the term"):
        condition_from_compile(query(ref("data", "partial", "missing")))


def test_an_equality_of_two_values_and_of_a_free_variable() -> None:
    assert condition_from_compile(query([op("eq"), get("amount"), n(1)])) == {"eq": [AMOUNT, 1]}
    assert condition_from_compile(query([op("assign"), v("x"), v("y")])) is True


def test_object_get_with_a_free_output_variable_gives_no_condition() -> None:
    assert condition_from_compile(query([*get("amount")["value"], v("x")])) is True


def test_the_order_comparisons_and_member_are_conditions() -> None:
    for name in ("lt", "lte", "gt", "gte"):
        assert condition_from_compile(query([op(name), get("amount"), n(3)])) == {name: [AMOUNT, 3]}
    got = condition_from_compile(
        query([op("internal.member_2"), get("amount"), {"type": "array", "value": [n(1)]}])
    )
    assert got == {"in": [AMOUNT, [1]]}


def test_a_comparison_with_a_free_variable_raises() -> None:
    with pytest.raises(UnsupportedPlanError, match="a free variable"):
        condition_from_compile(query([op("neq"), get("amount"), v("x")]))


def test_a_negated_number_test_is_a_condition_and_a_negated_array_test_raises() -> None:
    got = condition_from_compile(query([op("is_number"), get("amount")], negated=True))
    assert got == {"not": {"or": [{"lt": [AMOUNT, 0]}, {"gte": [AMOUNT, 0]}]}}
    with pytest.raises(UnsupportedPlanError, match="a type test"):
        condition_from_compile(query([op("is_array"), get("amount")], negated=True))


def test_the_is_array_guard_goes_away_with_an_in_comparison() -> None:
    team = get("team")
    got = condition_from_compile(
        query(
            [op("is_array"), team],
            [op("internal.member_2"), n(1), team],
        )
    )
    assert got == {"in": [1, {"ref": "resource.attributes.team"}]}


def test_an_is_array_guard_alone_raises() -> None:
    with pytest.raises(UnsupportedPlanError, match=r"a type test \(is_array\)"):
        condition_from_compile(query([op("is_array"), get("team")]))


def test_an_is_number_guard_of_a_free_variable_raises() -> None:
    with pytest.raises(UnsupportedPlanError, match=r"a type test \(is_number\)"):
        condition_from_compile(query([op("is_number"), v("x")]))


def test_a_list_that_is_not_of_literals_raises() -> None:
    items = {"type": "array", "value": [get("a")]}
    with pytest.raises(UnsupportedPlanError, match="a list that is not of literals"):
        condition_from_compile(query([op("internal.member_2"), get("amount"), items]))


def test_a_term_that_is_not_a_value_raises() -> None:
    other = {"type": "set", "value": []}
    with pytest.raises(UnsupportedPlanError, match="the term"):
        condition_from_compile(query([op("eq"), get("amount"), other]))
    call = {"type": "call", "value": [op("object.get"), ref("input", "resource"), n(1), n(2)]}
    with pytest.raises(UnsupportedPlanError, match="the term"):
        condition_from_compile(query([op("eq"), get("amount"), call]))


def test_a_variable_bound_to_a_literal_is_followed() -> None:
    got = condition_from_compile(query([op("eq"), v("x"), s("a")], [op("eq"), get("team"), v("x")]))
    assert got == {"eq": [{"ref": "resource.attributes.team"}, "a"]}


def test_the_resource_references_that_a_plan_can_hold() -> None:
    got = condition_from_compile(query([op("eq"), ref("input", "resource", "id"), s("r1")]))
    assert got == {"eq": [{"ref": "resource.id"}, "r1"]}
    with pytest.raises(UnsupportedPlanError, match=r"input\.principal\.id"):
        condition_from_compile(query([op("eq"), ref("input", "principal", "id"), s("r1")]))


def module_for(when: Any) -> str:
    policy: Any = {
        "roles": {},
        "rules": [{"name": "x", "effect": "allow", "permissions": ["*"], "when": when}],
    }
    return rego_module(policy, "p")


def test_each_operator_is_a_rego_rule() -> None:
    team = {"ref": "principal.attributes.team"}
    assert 'bd_c0 if object.get(input.principal.attributes, "team", null) != "a"' in module_for(
        {"ne": [team, "a"]}
    )
    assert 'bd_c0 if bd_in(object.get(input.principal, "id", null), ["a"])' in module_for(
        {"in": [{"ref": "principal.id"}, ["a"]]}
    )
    assert 'bd_c0 if bd_gte(object.get(input.context, "n", null), 3)' in module_for(
        {"gte": [{"ref": "context.n"}, 3]}
    )
    assert 'bd_c0 if object.get(input.resource, "tenant", null) == "t"' in module_for(
        {"eq": [{"ref": "resource.tenant"}, "t"]}
    )


def test_an_operator_that_spec_11_3_does_not_define_raises() -> None:
    with pytest.raises(ValueError, match=r'"xx" is not a condition of SPEC 11\.3'):
        module_for({"xx": [1, 2]})


def test_a_reference_with_a_wrong_path_raises() -> None:
    for path in ("context.a.b", "principal.name", "resource.attributes", "other.x"):
        with pytest.raises(ValueError, match=r"is not a reference of SPEC 11\.3"):
            module_for({"eq": [{"ref": path}, 1]})


def test_a_chain_of_support_rules_costs_three_stack_frames_for_each_level() -> None:
    # A list comprehension has a frame of its own before Python 3.12.
    frames = 3 if sys.version_info >= (3, 12) else 4
    last = 250
    rules: list[dict[str, Any]] = []
    for i in range(last):
        body: list[Any] = (
            [{"index": 0, "negated": True, "terms": ref("data", "partial", f"__not{i + 1}__")}]
            if i < last - 1
            else [{"index": 0, "terms": [op("neq"), get("visibility"), s("public")]}]
        )
        head = {"name": f"__not{i}__", "value": {"type": "boolean", "value": True}}
        rules.append({"head": head, "body": body})
    result = {
        "result": {
            "queries": [[{"index": 0, "terms": ref("data", "partial", "__not0__")}]],
            "support": [{"package": {"path": [v("data"), s("partial")]}, "rules": rules}],
        }
    }
    limit = sys.getrecursionlimit()
    sys.setrecursionlimit(_stack_depth() + last * frames + 40)
    try:
        assert isinstance(condition_from_compile(result), dict)
    finally:
        sys.setrecursionlimit(limit)


def _stack_depth() -> int:
    frame: Any = sys._getframe()
    depth = 0
    while frame is not None:
        depth += 1
        frame = frame.f_back
    return depth
