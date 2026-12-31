from typing import Any

import pytest
from django.contrib.auth import authenticate
from django.contrib.auth.models import AnonymousUser, User
from django.core.exceptions import PermissionDenied
from django.test import RequestFactory

from benchdog_django.authz import conf, model_resource, principal_of, split_permission
from benchdog_django.authz.backend import AuthzBackend
from tests.authzapp.models import Row


def user(name: str, *, active: bool = True) -> User:
    return User(username=name, is_active=active)


def test_has_perm_asks_authz_for_the_kind_and_the_action() -> None:
    assert user("val").has_perm("invoice.read")
    assert not user("olga").has_perm("invoice.read")
    assert not user("val").has_perm("invoice.approve")
    assert not user("nobody").has_perm("invoice.read")
    assert not AnonymousUser().has_perm("invoice.read")


def test_has_perm_with_an_object_checks_its_resource() -> None:
    assert user("olga").has_perm("invoice.read", Row(id="i2", ownerId="olga"))
    assert not user("olga").has_perm("invoice.read", Row(id="i3", ownerId="zed"))


def test_a_deny_rule_and_a_failed_check_stop_the_other_backends() -> None:
    backend = AuthzBackend()
    with pytest.raises(PermissionDenied, match="DENY"):
        backend.has_perm(user("amy"), "invoice.approve")
    with pytest.raises(PermissionDenied, match="ERROR"):
        backend.has_perm(user("broken"), "invoice.read")
    # Django catches PermissionDenied and gives False.
    assert not user("amy").has_perm("invoice.approve")
    assert user("mia").has_perm("invoice.approve")


def test_a_permission_with_no_dot_is_false() -> None:
    assert not AuthzBackend().has_perm(user("val"), "read")


def test_the_backend_signs_in_no_one() -> None:
    assert authenticate(username="val") is None
    assert authenticate(username="val", password="x") is None


def test_a_failed_resource_setting_denies(settings: Any) -> None:
    def fails(kind: str, obj: Any) -> Any:
        raise RuntimeError("no resource")

    settings.BENCHDOG_AUTHZ = {**settings.BENCHDOG_AUTHZ, "resource": fails}
    with pytest.raises(PermissionDenied, match="ERROR"):
        AuthzBackend().has_perm(user("val"), "invoice.read", Row(id="i1"))


def test_the_default_principal_of_a_user(settings: Any) -> None:
    settings.BENCHDOG_AUTHZ = {"authz": settings.BENCHDOG_AUTHZ["authz"]}
    # The primary key is the id. The grant store gives the roles.
    assert conf.user_principal(User(pk=7, username="val")) == {
        "id": "7",
        "kind": "user",
        "roles": [],
        "attributes": {},
    }
    assert conf.user_principal(User(pk=7, is_active=False)) is None
    assert conf.user_principal(AnonymousUser()) is None
    assert conf.user_principal(None) is None
    request = RequestFactory().get("/")
    request.user = User(pk=8)
    assert principal_of(request) == {"id": "8", "kind": "user", "roles": [], "attributes": {}}
    assert not User(pk=7, username="val").has_perm("invoice.read")


def test_split_permission_and_model_resource() -> None:
    assert split_permission("invoice.read") == ("invoice", "read")
    assert split_permission("billing.invoice.read") == ("billing.invoice", "read")
    for bad in ["read", ".read", "invoice."]:
        with pytest.raises(ValueError):
            split_permission(bad)
    assert model_resource("invoice", None) == {"kind": "invoice", "attributes": {}}
    assert model_resource("invoice", User(pk=7)) == {"kind": "invoice", "id": "7", "attributes": {}}
    assert model_resource("x", Row(id="i2", ownerId="olga")) == {
        "kind": "invoice",
        "id": "i2",
        "attributes": {"ownerId": "olga"},
    }
