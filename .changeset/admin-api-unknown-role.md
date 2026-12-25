---
'@benchdog-ts/admin-api': patch
---

Security: the admin API refuses a role that it does not know. Before, a value of `roleFor` that is not `viewer`, `editor`, `approver` or `admin`, for example `owner`, gave the user all rights in that environment. Such a value now gives no access: each route answers 403, and `GET /me` does not list it. This is for a host with no Authz. With Authz, the dashboard policy decides, as before. When your `roleFor` can give a different value, change it to one of the four roles or `null`.
