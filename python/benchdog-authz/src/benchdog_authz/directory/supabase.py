"""The Supabase Auth admin API as a directory (decision 12).

The roles and the tenant are in ``app_metadata``. The Supabase claim mapper reads them.
"""

import time
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from ..types import DirectoryPage, DirectoryUser, InviteResult
from ._http import JsonApi, Transport, segment


def _banned(until: Any, now: float) -> bool:
    if not isinstance(until, str) or not until:
        return False
    try:
        moment = datetime.fromisoformat(until)
    except ValueError:
        return False
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment.timestamp() > now


def _user(u: Any, now: float) -> DirectoryUser:
    user: DirectoryUser = {"id": u["id"]}
    if u.get("email"):
        user["email"] = u["email"]
    name = (u.get("user_metadata") or {}).get("name")
    if name:
        user["name"] = name
    user["blocked"] = _banned(u.get("banned_until"), now)
    roles = (u.get("app_metadata") or {}).get("roles")
    if isinstance(roles, list):
        user["roles"] = [r for r in roles if isinstance(r, str)]
    return user


def _has_email(user: dict[str, Any], query: str | None) -> bool:
    """True when there is no query, or the email of the user has the query in it."""
    return not query or query in (user.get("email") or "")


class SupabaseDirectory:
    """The Supabase Auth admin API as a directory. Make it with ``supabase_directory``."""

    def __init__(
        self,
        *,
        url: str,
        service_role_key: str,
        transport: Transport | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._clock = clock
        self._api = JsonApi(
            "Supabase",
            f"{url.rstrip('/')}/auth/v1",
            lambda: {"apikey": service_role_key, "authorization": f"Bearer {service_role_key}"},
            transport,
        )

    def _update(self, id: str, body: dict[str, Any]) -> None:
        self._api.call("PUT", f"/admin/users/{segment(id)}", body)

    def get(self, id: str) -> DirectoryUser | None:
        found = self._api.call("GET", f"/admin/users/{segment(id)}")
        return None if found is None else _user(found, self._clock())

    def invite(
        self,
        email: str,
        name: str | None = None,
        tenant: str | None = None,
        roles: list[str] | None = None,
    ) -> InviteResult:
        """Sends the Supabase invite email. Then puts the tenant and the roles in app_metadata.

        Supabase does not use ``name`` here.
        """
        made = self._api.call("POST", "/invite", {"email": email})
        if made is None:
            return {}
        if tenant or roles is not None:
            metadata: dict[str, Any] = {}
            if tenant:
                metadata["tenant"] = tenant
            if roles is not None:
                metadata["roles"] = roles
            self._update(made["id"], {"app_metadata": metadata})
        return {"id": made["id"]}

    def block(self, id: str) -> None:
        """Bans the user for 100 years."""
        self._update(id, {"ban_duration": "876000h"})

    def unblock(self, id: str) -> None:
        self._update(id, {"ban_duration": "none"})

    def remove(self, id: str) -> None:
        self._api.call("DELETE", f"/admin/users/{segment(id)}")

    def set_idp_roles(self, id: str, roles: list[str], tenant: str | None = None) -> None:
        """Puts the roles (and the tenant, when given) in app_metadata."""
        metadata: dict[str, Any] = {"tenant": tenant} if tenant else {}
        metadata["roles"] = roles
        self._update(id, {"app_metadata": metadata})

    # The last method: in the class body, the name "list" is this method after this line.
    def list(
        self, query: str | None = None, limit: int | None = None, cursor: str | None = None
    ) -> DirectoryPage:
        """Gives one page of users. The cursor is the page number (the first page is 1).

        The admin API has no search: the filter on the email runs on the one page.
        """
        size = 50 if limit is None else limit
        page = int(cursor or 1)
        got = self._api.call("GET", f"/admin/users?page={page}&per_page={size}") or {}
        users = got.get("users") or []
        now = self._clock()
        found = [u for u in users if _has_email(u, query)]
        result: DirectoryPage = {"users": [_user(u, now) for u in found]}
        if len(users) == size:
            result["next"] = str(page + 1)
        return result


def supabase_directory(
    *,
    url: str,
    service_role_key: str,
    transport: Transport | None = None,
    clock: Callable[[], float] = time.time,
) -> SupabaseDirectory:
    """Makes the Supabase directory.

    ``url`` is the project URL, for example ``https://abc.supabase.co``. Keep the service role
    key on the server. ``clock`` gives the time in seconds since the epoch.
    """
    return SupabaseDirectory(
        url=url, service_role_key=service_role_key, transport=transport, clock=clock
    )
