"""WorkOS User Management as a directory, and the WorkOS Directory Sync webhook (decision 12).

The directory uses the HTTP API with the standard library. Only the webhook needs the WorkOS
SDK (the ``workos`` extra). This module does not import the SDK until a webhook needs it.
"""

import json
from collections.abc import Callable
from typing import Any, Literal, NotRequired, Protocol, TypedDict

from ..types import (
    DirectoryPage,
    DirectoryUser,
    Grant,
    GrantStore,
    InviteResult,
    StoreAuditInput,
)
from ._http import DirectoryError, JsonApi, Transport, full_name, query_string, segment


def _user(u: Any) -> DirectoryUser:
    user: DirectoryUser = {"id": u["id"]}
    if u.get("email"):
        user["email"] = u["email"]
    name = full_name(u.get("first_name"), u.get("last_name"))
    if name:
        user["name"] = name
    return user


class WorkosDirectory:
    """WorkOS User Management as a directory. Make it with ``workos_directory``.

    WorkOS has no user ban. ``block`` deactivates the organization memberships of the user,
    and ``unblock`` reactivates them.
    """

    def __init__(self, *, api_key: str, transport: Transport | None = None) -> None:
        self._api = JsonApi(
            "WorkOS",
            "https://api.workos.com",
            lambda: {"authorization": f"Bearer {api_key}"},
            transport,
        )

    def _memberships(self, id: str, organization: str | None = None) -> list[str]:
        params = {"user_id": id}
        if organization:
            params["organization_id"] = organization
        path = f"/user_management/organization_memberships?{query_string(params)}"
        got = self._api.call("GET", path) or {}
        return [str(m["id"]) for m in got.get("data") or []]

    def _each(self, id: str, verb: Literal["deactivate", "reactivate"]) -> None:
        for membership in self._memberships(id):
            self._api.call("PUT", f"/user_management/organization_memberships/{membership}/{verb}")

    def get(self, id: str) -> DirectoryUser | None:
        found = self._api.call("GET", f"/user_management/users/{segment(id)}")
        return None if found is None else _user(found)

    def invite(
        self,
        email: str,
        name: str | None = None,
        tenant: str | None = None,
        roles: list[str] | None = None,
    ) -> InviteResult:
        """Sends a WorkOS invitation, to the organization ``tenant`` when given.

        The first role is the role of the membership. WorkOS does not use ``name`` here.
        """
        body: dict[str, Any] = {"email": email}
        if tenant:
            body["organization_id"] = tenant
        if roles and roles[0]:
            body["role_slug"] = roles[0]
        self._api.call("POST", "/user_management/invitations", body)
        return {}

    def block(self, id: str) -> None:
        self._each(id, "deactivate")

    def unblock(self, id: str) -> None:
        self._each(id, "reactivate")

    def remove(self, id: str) -> None:
        self._api.call("DELETE", f"/user_management/users/{segment(id)}")

    def set_idp_roles(self, id: str, roles: list[str], tenant: str | None = None) -> None:
        """Sets the role of the membership in the organization ``tenant``.

        A role belongs to an organization membership, so give the tenant. A membership has one
        role.
        """
        if not tenant:
            raise DirectoryError(
                "WorkOS: a role belongs to an organization membership: give the tenant"
            )
        if len(roles) != 1:
            raise DirectoryError("WorkOS: a membership has one role")
        found = self._memberships(id, tenant)
        if not found:
            raise DirectoryError(f"WorkOS: the user is not in the organization {tenant}")
        path = f"/user_management/organization_memberships/{found[0]}"
        self._api.call("PUT", path, {"role_slug": roles[0]})

    # The last method: in the class body, the name "list" is this method after this line.
    def list(
        self, query: str | None = None, limit: int | None = None, cursor: str | None = None
    ) -> DirectoryPage:
        """Finds users by email. The cursor is the ``after`` cursor of WorkOS."""
        params = {"limit": str(50 if limit is None else limit)}
        if cursor:
            params["after"] = cursor
        if query:
            params["email"] = query
        page = self._api.call("GET", f"/user_management/users?{query_string(params)}") or {}
        result: DirectoryPage = {"users": [_user(u) for u in page.get("data") or []]}
        after = (page.get("list_metadata") or {}).get("after")
        if after:
            result["next"] = after
        return result


def workos_directory(*, api_key: str, transport: Transport | None = None) -> WorkosDirectory:
    """Makes the WorkOS directory. ``api_key`` is the WorkOS API key (``sk_...``)."""
    return WorkosDirectory(api_key=api_key, transport=transport)


class WebhookVerifier(Protocol):
    """The part of ``WorkOSClient.webhooks`` that the webhook calls."""

    def verify_header(
        self,
        *,
        event_body: bytes | str,
        event_signature: str,
        secret: str,
        tolerance: int | None = None,
    ) -> None: ...


class WorkosWebhookClient(Protocol):
    """A WorkOS client (``workos.WorkOSClient``)."""

    @property
    def webhooks(self) -> WebhookVerifier: ...


class DirectorySyncUser(TypedDict):
    """The directory user of an event, as ``subject_of`` gets it."""

    id: str
    email: NotRequired[str]


SIGNATURE_HEADER = "workos-signature"
"""The name of the request header that has the signature."""

AUDIT: StoreAuditInput = {
    "actor": {"id": "scim:workos"},
    "source": "external",
    "reason": "Directory Sync",
}
"""The audit input of each grant change that the webhook makes."""


def _grant(subject: str, role: str, tenant: object) -> Grant:
    made: Grant = {"subject": subject, "role": role}
    if isinstance(tenant, str) and tenant:
        made["tenant"] = tenant
    return made


class DirectorySyncWebhook:
    """The handler of the WorkOS Directory Sync events. Make it with ``directory_sync_webhook``.

    It has no web framework in it. Give ``handle`` the raw request body and the value of the
    ``WorkOS-Signature`` header. Send the status and the JSON body that it gives.
    """

    # skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
    def __init__(
        self,
        *,
        workos: WorkosWebhookClient,
        secret: str,
        store: GrantStore,
        group_roles: dict[str, str],
        subject_of: Callable[[DirectorySyncUser], str] | None = None,
        tolerance: int | None = None,
    ) -> None:
        self._verifier = workos.webhooks
        self._secret = secret
        self._store = store
        self._group_roles = group_roles
        self._subject_of = subject_of or (lambda user: user["id"])
        self._tolerance = tolerance

    def handle(self, payload: bytes | str, signature_header: str) -> tuple[int, dict[str, Any]]:
        """Checks the signature, then changes the grants for the event.

        A bad signature gives 401 and no change. A good request gives 200.
        """
        try:
            self._verifier.verify_header(
                event_body=payload,
                event_signature=signature_header,
                secret=self._secret,
                tolerance=self._tolerance,
            )
        except ValueError:
            return 401, {"error": "invalid signature"}
        event = json.loads(payload)
        name = event.get("event") if isinstance(event, dict) else None
        data = event.get("data") if isinstance(event, dict) else None
        if not isinstance(data, dict):
            data = {}
        tenant = data.get("organization_id")
        self._on_membership(name, data, tenant)
        if name == "dsync.user.deleted" and isinstance(data.get("id"), str):
            self._on_user_deleted(data["id"], tenant)
        return 200, {"received": True}

    def _role_of(self, data: dict[str, Any]) -> str | None:
        """The Benchdog role of the group of the event, when the group has one."""
        group = data.get("group")
        if isinstance(group, dict) and isinstance(group.get("name"), str):
            return self._group_roles.get(group["name"])
        return None

    def _on_membership(self, name: object, data: dict[str, Any], tenant: object) -> None:
        """Grants or revokes the role of the group, when a user joins or leaves it."""
        user = data.get("user")
        role = self._role_of(data)
        if not (isinstance(user, dict) and isinstance(user.get("id"), str) and role):
            return
        who: DirectorySyncUser = {"id": user["id"]}
        if isinstance(user.get("email"), str):
            who["email"] = user["email"]
        if name == "dsync.group.user_added":
            self._store.grant(_grant(self._subject_of(who), role, tenant), AUDIT)
        if name == "dsync.group.user_removed":
            self._store.revoke(_grant(self._subject_of(who), role, tenant), AUDIT)

    def _on_user_deleted(self, user_id: str, tenant: object) -> None:
        """Revokes each grant of the deleted user in the organization of the event."""
        subject = self._subject_of({"id": user_id})
        for held in self._store.grants_for(subject):
            if held.get("tenant") == tenant:
                self._store.revoke(held, AUDIT)


# skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
def directory_sync_webhook(
    *,
    secret: str,
    store: GrantStore,
    group_roles: dict[str, str],
    subject_of: Callable[[DirectorySyncUser], str] | None = None,
    workos: WorkosWebhookClient | None = None,
    api_key: str | None = None,
    tolerance: int | None = None,
) -> DirectorySyncWebhook:
    """Makes the handler of the WorkOS Directory Sync events (decision 12).

    A user that joins a group in ``group_roles`` (group name to Benchdog role) gets the role in
    the organization of the directory. A user that leaves the group, or that WorkOS deletes,
    loses it. Each change goes to the authz audit log (actor ``scim:workos``, source
    ``external``). A request with a bad signature gets 401 and changes nothing. Benchdog does
    not run a SCIM server.

    ``secret`` is the secret of the webhook endpoint in the WorkOS dashboard. ``subject_of``
    gives the grant subject of a directory user. The default is the directory user id. The
    WorkOS SDK checks the signature: give a ``workos.WorkOSClient`` as ``workos``, or give
    ``api_key`` and the webhook makes the client. ``tolerance`` is the maximum age of an event
    in seconds (the SDK default is 180).
    """
    if workos is None:
        from workos import WorkOSClient

        workos = WorkOSClient(api_key=api_key)
    return DirectorySyncWebhook(
        workos=workos,
        secret=secret,
        store=store,
        group_roles=group_roles,
        subject_of=subject_of,
        tolerance=tolerance,
    )
