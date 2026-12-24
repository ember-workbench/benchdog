"""The authz audit chain (SPEC 11.10).

The entries use the format, the canonical JSON and the hash chain of SPEC section 8. This
module uses the section 8 code of the ``benchdog`` package.
"""

import copy
import math
from typing import Any, Final, Literal, TypeAlias

from benchdog.audit import GENESIS_HASH, canonical_json, hash_entry, verify_chain
from benchdog.store import iso_time

from .types import Grant, RoleDefinition, StoreAuditInput

__all__ = [
    "CODE_AUDIT",
    "GENESIS_HASH",
    "AuthzAuditAction",
    "canonical_json",
    "grant_record",
    "hash_entry",
    "next_entry",
    "role_record",
    "verify_chain",
]

AuthzAuditAction: TypeAlias = Literal[
    "authz.role.create",
    "authz.role.update",
    "authz.role.delete",
    "authz.grant.create",
    "authz.grant.delete",
]
"""The actions of the authz audit chain (SPEC 11.10)."""

CODE_AUDIT: Final[StoreAuditInput] = {"actor": {"id": "benchdog:code"}, "source": "code"}
"""The actor of a change that gives no audit input (a change in code)."""


# skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
def next_entry(
    last: dict[str, Any] | None,
    action: AuthzAuditAction,
    before: dict[str, Any] | None,
    after: dict[str, Any] | None,
    audit: StoreAuditInput,
    now: float,
) -> dict[str, Any]:
    """The next entry of the chain, with its hash. A store calls it in the same step as the
    change.

    ``now`` is in seconds since the epoch. The ``at`` field has whole seconds, as in the
    TypeScript core.
    """
    body: dict[str, Any] = {
        "seq": (last["seq"] if last else 0) + 1,
        "at": iso_time(float(math.floor(now))),
        "environment": "authz",
        "action": action,
        "actor": copy.deepcopy(audit["actor"]),
        "source": audit["source"],
    }
    if "reason" in audit:
        body["reason"] = audit["reason"]
    body["before"] = copy.deepcopy(before)
    body["after"] = copy.deepcopy(after)
    body["prevHash"] = last["hash"] if last else GENESIS_HASH
    return {**body, "hash": hash_entry(body)}


def grant_record(g: Grant) -> dict[str, Any]:
    """A grant as the audit chain keeps it: with ``effect``, and with no missing fields."""
    out: dict[str, Any] = {
        "subject": g["subject"],
        "role": g["role"],
        "effect": g.get("effect", "allow"),
    }
    if "tenant" in g:
        out["tenant"] = g["tenant"]
    if "resource" in g:
        out["resource"] = {"kind": g["resource"]["kind"], "id": g["resource"]["id"]}
    return out


def role_record(name: str, role: RoleDefinition) -> dict[str, Any]:
    """A role as the audit chain keeps it."""
    out: dict[str, Any] = {"name": name, "permissions": list(role["permissions"])}
    if "description" in role:
        out["description"] = role["description"]
    return out
