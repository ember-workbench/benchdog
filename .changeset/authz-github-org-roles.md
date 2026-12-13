---
'@benchdog-ts/authz': minor
---

Add `githubOrgRoles`: map a verified GitHub login to a role from the teams of a GitHub
organization. It uses the org membership and the team memberships, caches each login for 5
minutes or less, ignores pending invitations, and throws when GitHub fails.
