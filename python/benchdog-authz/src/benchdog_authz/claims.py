"""Claim mappers (SPEC 11.8): token claims to a principal, for each identity provider.

Each mapper takes claims that the host checked (the signature, the issuer, the audience and the
expiry). The mappers do not check tokens. ``vectors/authz/claims.json`` has the rules for each
IdP, with the docs URL of the vendor token shape.
"""

import re
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Final, TypeAlias

from .types import Kind, Principal

Claims: TypeAlias = dict[str, Any]


class _Missing:
    """A claim that the token does not have. ``None`` is a JSON null, which is a value."""


MISSING: Final = _Missing()

DEFAULT_AUTH0_ROLES_CLAIM: Final = "https://benchdog.dev/roles"
"""Auth0 adds roles to a token only with an Action, in a namespaced claim."""

_COMMON: Final = ("email", "groups", "amr", "acr", "aal")


def read_path(claims: Claims, path: str) -> Any:
    """Reads a claim by a dot path (``realm_access.roles``). Gives ``MISSING`` when there is no
    claim.

    A claim name that has dots (for example ``https://benchdog.dev/roles``) is read first as one
    name.
    """
    if path in claims:
        return claims[path]
    value: Any = claims
    for part in path.split("."):
        if not isinstance(value, dict) or part not in value:
            return MISSING
        value = value[part]
    return value


def strings(x: Any) -> list[str]:
    """The strings of a list, or an empty list."""
    return [s for s in x if isinstance(s, str)] if isinstance(x, list) else []


def colon_to_dot(s: str) -> str:
    """``invoice:read`` is the permission ``invoice.read`` (SPEC 11.8)."""
    return s.replace(":", ".")


def scope_permissions(scope: Any) -> list[str]:
    """The scopes of a token (separated by spaces) that name a permission (``a:b``)."""
    if not isinstance(scope, str):
        return []
    return [colon_to_dot(s) for s in re.split(r"\s+", scope) if ":" in s]


def common_attributes(claims: Claims) -> dict[str, Any]:
    """The common attributes (email, groups, amr, acr, aal), each only when the token has it."""
    return {name: claims[name] for name in _COMMON if name in claims}


def is_service_token(claims: Claims) -> bool:
    """True for a client-credentials (machine to machine) token (SPEC 11.8, decision 18)."""
    return claims.get("gty") == "client-credentials" or claims.get("idtyp") == "app"


@dataclass(frozen=True)
class _Parts:
    """The values that ``make_principal`` takes from a mapper."""

    tenant: Any
    roles: list[str]
    permissions: list[str]
    attributes: dict[str, Any]
    idp: str
    kind: Kind | None = None


def make_principal(claims: Claims, parts: _Parts) -> Principal:
    """Makes a principal. ``tenant`` is left out when it is not a string.

    Raises ``ValueError`` when the token has no subject (``sub``).
    """
    sub = claims.get("sub")
    if not isinstance(sub, str) or sub == "":
        raise ValueError(f"{parts.idp}: the token has no subject (sub).")
    out: Principal = {
        "id": sub,
        "kind": parts.kind or ("service" if is_service_token(claims) else "user"),
        "roles": parts.roles,
        "permissions": parts.permissions,
        "attributes": parts.attributes,
    }
    if isinstance(parts.tenant, str):
        out["tenant"] = parts.tenant
    return out


def _object(x: Any) -> Claims:
    return x if isinstance(x, dict) else {}


def map_oidc_claims(
    claims: Claims,
    *,
    roles_claim: str | None = None,
    tenant_claim: str | None = None,
    groups_claim: str = "groups",
) -> Principal:
    """The generic OIDC claim mapper (``oidc`` in the claims vectors).

    The claims are dot paths. ``roles_claim`` (for example ``realm_access.roles``) and
    ``tenant_claim`` (for example ``tid``) have no default.
    """
    attributes = common_attributes(claims)
    attributes.pop("groups", None)
    groups = read_path(claims, groups_claim)
    if groups is not MISSING:
        attributes["groups"] = groups
    scope = claims.get("scope")
    return make_principal(
        claims,
        _Parts(
            tenant=read_path(claims, tenant_claim) if tenant_claim else None,
            roles=strings(read_path(claims, roles_claim)) if roles_claim else [],
            permissions=(
                scope_permissions(scope if scope is not None else claims.get("scp"))
                if is_service_token(claims)
                else []
            ),
            attributes=attributes,
            idp="OIDC",
        ),
    )


def map_auth0_claims(claims: Claims, *, roles_claim: str = DEFAULT_AUTH0_ROLES_CLAIM) -> Principal:
    """The Auth0 claim mapper (``auth0`` in the claims vectors)."""
    service = is_service_token(claims)
    return make_principal(
        claims,
        _Parts(
            tenant=claims.get("org_id"),
            roles=[] if service else strings(read_path(claims, roles_claim)),
            permissions=(
                scope_permissions(claims.get("scope"))
                if service
                else [colon_to_dot(p) for p in strings(claims.get("permissions"))]
            ),
            attributes=common_attributes(claims),
            idp="Auth0",
        ),
    )


def _without_org(s: str) -> str:
    return s.removeprefix("org:")


def map_clerk_claims(claims: Claims) -> Principal:
    """The Clerk session token mapper (``clerk`` in the claims vectors).

    Version 2 has the organization in ``o``. Its permissions (``o.per``) need the ``fpm`` map,
    so the mapper does not read them. Version 1 has ``org_id``, ``org_role`` and
    ``org_permissions``.
    """
    v = claims.get("v")
    if v == 2 and not isinstance(v, bool):
        o = _object(claims.get("o"))
        role = o.get("rol")
        tenant = o.get("id")
        roles = [role] if isinstance(role, str) else []
        permissions: list[str] = []
    else:
        role = claims.get("org_role")
        tenant = claims.get("org_id")
        roles = [_without_org(role)] if isinstance(role, str) else []
        permissions = [
            colon_to_dot(_without_org(p)) for p in strings(claims.get("org_permissions"))
        ]
    return make_principal(
        claims,
        _Parts(
            tenant=tenant,
            roles=roles,
            permissions=permissions,
            attributes=common_attributes(claims),
            idp="Clerk",
        ),
    )


def map_workos_claims(claims: Claims) -> Principal:
    """The WorkOS AuthKit access token mapper (``workos`` in the claims vectors)."""
    role = claims.get("role")
    if isinstance(claims.get("roles"), list):
        roles = strings(claims["roles"])
    else:
        roles = [role] if isinstance(role, str) else []
    return make_principal(
        claims,
        _Parts(
            tenant=claims.get("org_id"),
            roles=roles,
            permissions=[colon_to_dot(p) for p in strings(claims.get("permissions"))],
            attributes=common_attributes(claims),
            idp="WorkOS",
        ),
    )


def map_supabase_claims(claims: Claims) -> Principal:
    """The Supabase Auth mapper (``supabase`` in the claims vectors).

    Supabase has no organizations. The tenant and the roles come from ``app_metadata``. The
    user cannot change it.
    """
    app = _object(claims.get("app_metadata"))
    attributes = common_attributes(claims)
    amr = claims.get("amr")
    if isinstance(amr, list):
        attributes["amr"] = [
            a["method"] for a in amr if isinstance(a, dict) and isinstance(a.get("method"), str)
        ]
    return make_principal(
        claims,
        _Parts(
            tenant=app.get("tenant"),
            roles=strings(app.get("roles")),
            permissions=[],
            attributes=attributes,
            idp="Supabase",
        ),
    )


def map_firebase_claims(claims: Claims) -> Principal:
    """The Firebase ID token mapper (``firebase`` in the claims vectors).

    Custom claims are at the top level. The tenant is the Identity Platform tenant
    (``firebase.tenant``).
    """
    firebase = _object(claims.get("firebase"))
    attributes = common_attributes(claims)
    provider = firebase.get("sign_in_provider")
    if isinstance(provider, str):
        attributes["amr"] = [provider]
    return make_principal(
        claims,
        _Parts(
            tenant=firebase.get("tenant"),
            roles=strings(claims.get("roles")),
            permissions=[],
            attributes=attributes,
            idp="Firebase",
        ),
    )


ClaimMapper: TypeAlias = Callable[[Claims], Principal]

MAPPERS: Final[dict[str, ClaimMapper]] = {
    "auth0": map_auth0_claims,
    "clerk": map_clerk_claims,
    "firebase": map_firebase_claims,
    "oidc": map_oidc_claims,
    "supabase": map_supabase_claims,
    "workos": map_workos_claims,
}
"""The mapper of each IdP, with its default configuration."""
