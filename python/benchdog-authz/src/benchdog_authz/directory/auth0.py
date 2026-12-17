"""The Auth0 Management API as a directory (decision 12)."""

import json
import time
import uuid
from collections.abc import Callable
from typing import Any

from ..types import DirectoryPage, DirectoryUser, InviteResult
from ._http import DirectoryError, HttpRequest, JsonApi, Transport, query_string, segment


def _user(u: Any) -> DirectoryUser:
    user: DirectoryUser = {"id": u["user_id"]}
    if u.get("email") is not None:
        user["email"] = u["email"]
    if u.get("name") is not None:
        user["name"] = u["name"]
    if u.get("blocked") is not None:
        user["blocked"] = u["blocked"]
    return user


class Auth0Directory:
    """The Auth0 Management API as a directory. Make it with ``auth0_directory``.

    The adapter gets a token with the client credentials of a machine-to-machine application.
    It keeps the token until one minute before the token expires.
    """

    # skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
    def __init__(
        self,
        *,
        domain: str,
        client_id: str,
        client_secret: str,
        connection: str,
        send_invite: Callable[[str, str], None] | None = None,
        transport: Transport | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        host = domain.removeprefix("https://").rstrip("/")
        self._base = f"https://{host}"
        self._client_id = client_id
        self._client_secret = client_secret
        self._connection = connection
        self._send_invite = send_invite
        self._clock = clock
        self._token: tuple[str, float] | None = None
        self._api = JsonApi("Auth0", f"{self._base}/api/v2", self._headers, transport)

    def _headers(self) -> dict[str, str]:
        return {"authorization": f"Bearer {self._bearer()}"}

    def _bearer(self) -> str:
        if self._token is not None and self._token[1] > self._clock():
            return self._token[0]
        body = {
            "grant_type": "client_credentials",
            "client_id": self._client_id,
            "client_secret": self._client_secret,
            "audience": f"{self._base}/api/v2/",
        }
        response = self._api.transport(
            HttpRequest(
                "POST",
                f"{self._base}/oauth/token",
                {"content-type": "application/json"},
                json.dumps(body).encode("utf-8"),
            )
        )
        if not 200 <= response.status < 300:
            raise DirectoryError(f"Auth0: the token request gave {response.status}")
        data = json.loads(response.body)
        value = str(data["access_token"])
        self._token = (value, self._clock() + float(data["expires_in"]) - 60)
        return value

    def get(self, id: str) -> DirectoryUser | None:
        found = self._api.call("GET", f"/users/{segment(id)}")
        return None if found is None else _user(found)

    def invite(
        self,
        email: str,
        name: str | None = None,
        tenant: str | None = None,
        roles: list[str] | None = None,
    ) -> InviteResult:
        """Makes the user and a password change ticket, then sends the ticket link.

        Auth0 has no invite for a database user. ``tenant`` and ``roles`` are not used: set
        the roles with ``set_idp_roles``.
        """
        body: dict[str, Any] = {
            "email": email,
            "connection": self._connection,
            "password": f"{uuid.uuid4()}Aa1!",
            "email_verified": False,
        }
        if name:
            body["name"] = name
        made = self._api.call("POST", "/users", body)
        if made is None:
            raise DirectoryError("Auth0: POST /users gave no user")
        user_id = str(made["user_id"])
        ticket = self._api.call("POST", "/tickets/password-change", {"user_id": user_id})
        if ticket is not None and self._send_invite is not None:
            self._send_invite(email, str(ticket["ticket"]))
        return {"id": user_id}

    def block(self, id: str) -> None:
        self._api.call("PATCH", f"/users/{segment(id)}", {"blocked": True})

    def unblock(self, id: str) -> None:
        self._api.call("PATCH", f"/users/{segment(id)}", {"blocked": False})

    def remove(self, id: str) -> None:
        self._api.call("DELETE", f"/users/{segment(id)}")

    def set_idp_roles(self, id: str, roles: list[str], tenant: str | None = None) -> None:
        """Adds the missing roles and removes the other roles. A role name must exist."""
        ids = self._role_ids(roles)
        if tenant:
            path = f"/organizations/{segment(tenant)}/members/{segment(id)}/roles"
        else:
            path = f"/users/{segment(id)}/roles"
        current = [str(r["id"]) for r in self._api.call("GET", path) or []]
        remove = [r for r in current if r not in ids]
        add = [r for r in ids if r not in current]
        if remove:
            self._api.call("DELETE", path, {"roles": remove})
        if add:
            self._api.call("POST", path, {"roles": add})

    def _role_ids(self, roles: list[str]) -> list[str]:
        """The Auth0 id of each role name. Raises when a role does not exist."""
        all_roles = self._api.call("GET", "/roles?per_page=100") or []
        known = {str(r["name"]): str(r["id"]) for r in all_roles}
        for name in roles:
            if name not in known:
                raise DirectoryError(f'Auth0: no role "{name}"')
        return [known[name] for name in roles]

    # The last method: in the class body, the name "list" is this method after this line.
    def list(
        self, query: str | None = None, limit: int | None = None, cursor: str | None = None
    ) -> DirectoryPage:
        """Finds users by a part of the email. The cursor is the page number."""
        size = 50 if limit is None else limit
        page = int(cursor or 0)
        params = {"per_page": str(size), "page": str(page), "search_engine": "v3"}
        if query:
            params["q"] = f"email:*{query}*"
        users = self._api.call("GET", f"/users?{query_string(params)}") or []
        result: DirectoryPage = {"users": [_user(u) for u in users]}
        if len(users) == size:
            result["next"] = str(page + 1)
        return result


# skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
def auth0_directory(
    *,
    domain: str,
    client_id: str,
    client_secret: str,
    connection: str,
    send_invite: Callable[[str, str], None] | None = None,
    transport: Transport | None = None,
    clock: Callable[[], float] = time.time,
) -> Auth0Directory:
    """Makes the Auth0 directory.

    ``domain`` is the Auth0 domain, for example ``acme.us.auth0.com``. The client must have
    access to the Management API. ``connection`` is the database connection for new users, for
    example ``Username-Password-Authentication``. ``send_invite(email, link)`` sends the invite
    link (a password change ticket). When it is not given, the adapter does not send the link.
    ``clock`` gives the time in seconds since the epoch.
    """
    return Auth0Directory(
        domain=domain,
        client_id=client_id,
        client_secret=client_secret,
        connection=connection,
        send_invite=send_invite,
        transport=transport,
        clock=clock,
    )
