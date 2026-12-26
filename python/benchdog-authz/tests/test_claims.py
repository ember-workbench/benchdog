from typing import Any

import pytest

from benchdog_authz import claims


def test_make_principal_takes_the_parts_as_keyword_arguments() -> None:
    principal = claims.make_principal(
        {"sub": "u1"},
        tenant="acme",
        roles=["viewer"],
        permissions=[],
        attributes={},
        idp="Mine",
    )
    assert principal == {
        "id": "u1",
        "kind": "user",
        "roles": ["viewer"],
        "permissions": [],
        "attributes": {},
        "tenant": "acme",
    }


def test_make_principal_takes_the_kind_and_leaves_out_a_tenant_that_is_not_a_string() -> None:
    principal = claims.make_principal(
        {"sub": "u1", "gty": "client-credentials"},
        tenant=7,
        roles=[],
        permissions=["a.b"],
        attributes={"x": 1},
        idp="Mine",
        kind="user",
    )
    assert principal["kind"] == "user"
    assert "tenant" not in principal
    service = claims.make_principal(
        {"sub": "u1", "idtyp": "app"},
        tenant=None,
        roles=[],
        permissions=[],
        attributes={},
        idp="Mine",
    )
    assert service["kind"] == "service"


@pytest.mark.parametrize("sub", [None, "", 5])
def test_make_principal_raises_when_the_token_has_no_subject(sub: Any) -> None:
    with pytest.raises(ValueError, match="Mine: the token has no subject"):
        claims.make_principal(
            {"sub": sub},
            tenant=None,
            roles=[],
            permissions=[],
            attributes={},
            idp="Mine",
        )
