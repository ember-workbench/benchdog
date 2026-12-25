# @benchdog-ts/admin-api

The [Benchdog](https://ember-workbench.dev/benchdog/) admin and client HTTP API (`spec/openapi.yaml`)
as one Fetch handler: `(request: Request) => Promise<Response>`. Express, plain Node, Hono,
Next.js route handlers and edge runtimes can all serve it. The Benchdog dashboard uses only this
API.

```ts
import { createAdminApi } from '@benchdog-ts/admin-api'

const handle = createAdminApi({
  store,
  environments: [{ name: 'staging', promotesTo: 'production' }, { name: 'production' }],
  authenticate: request => sessionUser(request), // your sign-in
  roleFor: (user, environment) => (user.admin ? 'admin' : 'viewer'),
  basePath: '/benchdog/api',
})
```

- `roleFor` gives `viewer`, `editor`, `approver` or `admin`, or `null`. A different value gives no
  access. With Authz, it can also give a role of your `dashboardPolicy`.
- Each write needs a reason, and goes into the audit log with the user and the source.
- `If-Match` with the `ETag` from a read stops a write over a change by another user.
- The flag validators are compiled from the spec's JSON Schemas at build time, so the handler
  runs where `new Function` is not allowed (Cloudflare Workers).

## Code references

The dashboard shows where the code uses each flag (`GET /references`). In production the source
code is usually not on the server, so make the references at build time:

```bash
npx benchdog refs --flags flags.json --path app --path lib --json > benchdog-refs.json
```

Then give them to the API, as an object or as an async function that reads them at request time:

```ts
createAdminApi({
  // ...
  references: async () => JSON.parse(await readFile('benchdog-refs.json', 'utf8')),
})
```

Without the `references` option, `GET /references` gives `404`, and the dashboard shows that
references are not configured.

## Groups and actors

A group stays a predicate that the app registers in code (`groups`), or a name in
`context.memberOf`. The `audience` option does not change evaluation. It tells the dashboard
which groups and actor types exist, and how to find an actor by name:

```ts
createAdminApi({
  // ...
  groups: { staff: actor => actor.attributes?.staff === true },
  audience: {
    groups: [{ key: 'staff', description: 'The employees' }],
    actorTypes: [{ type: 'user', label: 'A person' }],
    lookupActors: async ({ q, ids, type, limit }, user) =>
      ids ? usersByActorId(ids) : searchUsers(q, { type, limit }),
  },
})
```

Each part of `audience` is optional. `lookupActors` gets `q` (a text search) or `ids` (exact
actor ids), and gives `{ id, name?, note? }` objects, where `id` is a full actor id such as
`user:42`.

- `GET /audience?environment=<name>` gives `{ groups, actorTypes, actorLookup }`. A group has
  `key`, `description`, `registered` (the key is in `groups`) and `flags` (the flags of that
  environment with the key in `gates.groups`). The list has the groups of `audience.groups`, the
  keys of `groups`, and each name that only a flag uses. It needs a role in the environment.
- `GET /actors?q=<text>&type=<type>&limit=<n>` and `GET /actors?ids=<id>,<id>` give
  `{ actors }`. The limit is 1 through 50, and 10 if it is not given. Without `lookupActors`, the
  list is empty. A request with no `q` and no `ids` gives `422`. It needs a role in one
  environment or more.
- `GET /flags/<key>/check?environment=<name>&actor=<actorId>` gives `{ enabled, reason }`: the
  result of the flag for that actor, and the gate that decided it. The actor has an id only, so
  an expression or a group predicate that reads an attribute sees no attribute. It needs a role in
  the environment.

`GET /capabilities` has `audience: true` when the API has these routes.

## Authz routes

`@benchdog-ts/admin-api/authz` adds the Benchdog Authz admin routes under `/authz`: roles,
grants, effective permissions, explain, the authz audit chain and approvals. It needs
`@benchdog-ts/authz` (an optional peer dependency) and an authz store.

```ts
import { createAdminApi } from '@benchdog-ts/admin-api'
import { authzAdmin } from '@benchdog-ts/admin-api/authz'

const api = createAdminApi({
  ...options,
  authz: authzAdmin({ store: new PrismaAuthzStore(prisma), policy, protected: true }),
})
```

With `protected: true`, each role or grant change waits for a second person
(`POST /authz/approvals/{id}/approve`). The routes are in `spec/openapi.yaml` (tag `authz`).

Give `directory` (a `@benchdog-ts/directory-*` adapter) to list the users of the IdP and to
invite, block, unblock and remove them (`/authz/users/...`, permission `authz.user.manage`).
