# @benchdog-ts/authz

RBAC and ABAC for the host application: "can this user do this action on this resource". It is
part of [Benchdog](https://ember-workbench.dev/benchdog/). It does not do the login and it does not
make tokens. Identity comes from the auth library of the host. Decisions come from a policy
engine (Casbin, Cerbos, OPA or OpenFGA) behind one port.

```ts
import { MemoryGrantStore, createAuthz, memoryEngine } from '@benchdog-ts/authz'
import type { Policy } from '@benchdog-ts/authz'

const policy: Policy = {
  roles: {
    viewer: { permissions: ['invoice.read'] },
    accountant: { permissions: ['invoice.*'] },
  },
  rules: [
    {
      name: 'freeze-window',
      effect: 'deny',
      permissions: ['invoice.approve'],
      when: { eq: [{ ref: 'context.freeze' }, true] },
    },
  ],
}

const authz = createAuthz({ engine: memoryEngine(policy), grants: new MemoryGrantStore() })

await authz.can(principal, 'approve', { kind: 'invoice', id: '42', attributes: {} })
// { allow: true, reason: 'ALLOW', policy: 'role:accountant' }

await authz.scope(principal, 'read', 'invoice') // a QueryPlan for an ORM adapter
```

## What is in it

- The types of SPEC section 11: `Principal`, `Resource`, `Policy`, `Grant`, `Decision`,
  `QueryPlan`.
- `createAuthz`: merges the claim roles with the store grants (deny wins), calls the engine, and
  fails closed (`ERROR`) when the engine fails. `onDecision` gets each decision for the audit and
  log sinks.
- `memoryEngine`: the reference engine, in process, with no library.
- `MemoryGrantStore`, `effectiveRoles`, `evaluatePlan` and the condition evaluator.

It passes every vector in `spec/vectors/authz`.

## Roles from a GitHub organization

`githubOrgRoles` maps a GitHub login to a role. The role comes from the teams of a GitHub
organization. Benchdog does no login flow (ADR 0103): the host signs the person in with GitHub
and gives the verified login. The function uses no framework.

```ts
import { githubOrgRoles } from '@benchdog-ts/authz'

const github = githubOrgRoles({
  org: 'Ember-Workbench',
  teamPrefix: 'benchdog-',
  roles: ['viewer', 'editor', 'approver', 'admin'], // lowest to highest
  ownerRole: 'admin', // optional: the role of an org owner
  token: () => installationToken(), // a new token for each lookup
})

await github.roleFor('octocat') // 'editor', or undefined for no access
github.invalidate('octocat') // after a change, before the cache period ends
```

The default team map is the plural of each role: `benchdog-viewers` → `viewer`,
`benchdog-admins` → `admin`. To use other teams, give `teams`, for example
`{ admins: 'admin', members: 'member', 'on-call': 'admin' }`.

The rules:

- An active org owner gets `ownerRole` when it is set. When it is not set, an owner needs a team.
- Else the person gets the highest role of the prefixed teams where the membership is active.
  A pending invitation gives no role.
- Else the result is `undefined`. Logins compare with no case.
- A 404 from GitHub means "not a member". Any other error, a network error or a token error
  throws a `GitHubOrgError`. The error text has the status and the rate limit headers. The host
  must then refuse access. The function never gives a default role, and never gives a result
  that is older than `cacheMs`.

### GitHub calls

One lookup of one login makes these calls, with one token:

1. `GET /orgs/{org}/memberships/{login}`. A 404 or a pending membership stops the lookup.
2. `GET /orgs/{org}/teams/{slug}/memberships/{login}` for each team, from the highest role down.
   The first active membership stops the lookup.

So a lookup makes 1 to 1 + (number of teams) calls. For Benchdog (4 teams), that is 1 to 5
calls. Each login has one lookup or less in each cache period (`cacheMs`, default and maximum 5
minutes). Two calls for the same login at the same time share one lookup. The function does not
list the members of each team: that costs one page or more for each team, also for one person.

### The GitHub permission

Give the host one of these tokens:

- An installation token of a GitHub App on the organization, with the organization permission
  **Members: read**. This is the recommended token. It expires after one hour, so `token` is
  called for each lookup. A library such as `@octokit/auth-app` caches and refreshes it.
- A user token (or a fine-grained token) with `read:org` (Members: read).

### Give or remove access

1. Add the person to a team of the app in the organization, for example `benchdog-editors`. The
   person must accept the invitation: a pending membership gives no role.
2. To remove access, remove the person from the team. The role ends within `cacheMs`, or at once
   when the host calls `invalidate(login)`.

### Hono (the Benchdog admin API)

The `roleFor` of `@benchdog-ts/hono` gets the user from `authenticate`. Make `user.id` the
verified GitHub login.

```ts
import { benchdog } from '@benchdog-ts/hono'
import { githubOrgRoles } from '@benchdog-ts/authz'

const github = githubOrgRoles({
  org: 'Ember-Workbench',
  teamPrefix: 'benchdog-',
  roles: ['viewer', 'editor', 'approver', 'admin'],
  ownerRole: 'admin',
  token: () => installationToken(),
})

app.all(
  '/benchdog/api/*',
  benchdog({
    store,
    environments,
    authenticate: request => githubUserFromSession(request), // { id: login }
    roleFor: async user => (await github.roleFor(user.id)) ?? null,
    basePath: '/benchdog/api',
  }),
)
```

When `github.roleFor` throws, the admin API throws the error again. Hono then answers with a
500, and the request gets no access. Use `app.onError` to log it.

### Any other host

```ts
const kiln = githubOrgRoles({
  org: 'Ember-Workbench',
  teamPrefix: 'kiln-',
  roles: ['member', 'admin'],
  token: () => installationToken(),
})

async function requireRole(login: string, needed: 'member' | 'admin') {
  const role = await kiln.roleFor(login) // throws when GitHub fails: refuse access
  if (role === undefined) throw new Forbidden()
  if (needed === 'admin' && role !== 'admin') throw new Forbidden()
  return role
}
```
