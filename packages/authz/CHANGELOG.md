# @benchdog-ts/authz

## 0.10.1

### Patch Changes

- Updated dependencies [488bdfa]
  - @benchdog-ts/core@0.10.1

## 0.10.0

### Patch Changes

- Updated dependencies [ddc0ec4]
  - @benchdog-ts/core@0.10.0

## 0.9.0

### Minor Changes

- 0bf046c: Add `githubOrgRoles`: map a verified GitHub login to a role from the teams of a GitHub
  organization. It uses the org membership and the team memberships, caches each login for 5
  minutes or less, ignores pending invitations, and throws when GitHub fails.

### Patch Changes

- @benchdog-ts/core@0.9.0

## 0.8.0

### Patch Changes

- Updated dependencies [8e73103]
- Updated dependencies [1922838]
- Updated dependencies [4b1d738]
- Updated dependencies [7e11daf]
- Updated dependencies [cebeb9a]
- Updated dependencies [9ceea7c]
- Updated dependencies [fc87774]
  - @benchdog-ts/core@0.8.0

## 0.7.0

### Patch Changes

- @benchdog-ts/core@0.7.0

## 0.6.0

### Minor Changes

- 4a4206a: Add the Authz admin routes (`@benchdog-ts/admin-api/authz`): roles, grants, effective
  permissions, explain, the authz audit chain and four-eyes approvals. `@benchdog-ts/authz` gets
  `sampledDecisions` (denials with a rate limit, a sample of the allows), OpenTelemetry spans for
  each check (`tracer`), and `policyWithStoreRoles`.
- 546db37: Add Authz: RBAC and ABAC for the host application. `@benchdog-ts/authz` has the contract,
  the grant merge, `can`, `canMany`, `scope` and a reference engine. `@benchdog-ts/authz-casbin`
  is the default Casbin engine.
- d801123: Add the `@benchdog-ts/directory-*` packages (Auth0, Clerk, WorkOS, Supabase, Firebase): list,
  invite, block, remove and set IdP roles. The Authz admin API takes a `directory` adapter for the
  user routes. `@benchdog-ts/directory-workos` has a route for WorkOS Directory Sync events.
- d1ba5a5: Add query filters for `authz.scope()`: `planToPrismaWhere` and `planToDrizzleWhere`, on the
  null-safe `buildFilter` of the core.
- eb34c85: Add the `./authz` subpath to the front-end packages: React (`AuthzProvider`, `useCan`, `<Can>`),
  Vue (`createAuthzPlugin`, `useCan`, `<Can>`), Svelte (`can` and `principal` stores) and Ember
  (the `authz` service, the `can` helper, `<Can>` and `requireCan`). `@benchdog-ts/authz` gets
  `decisionsFor` (on the server) and `AuthzClient` (in the browser).
- d69ac89: Add the `./authz` subpath to the TS host packages: Express, Fastify and Hono middleware
  (`authz`, `can`, `requirePrincipal`, `scope`), a NestJS guard with `@Can()` and
  `@Authenticated()`, Next.js route handler and server action helpers, and Remix loader and
  action helpers. `@benchdog-ts/authz` gets `authorize` and `deniedBody`, the shared check.
- 10311c1: Add `@benchdog-ts/authz-openfga`: the OpenFGA engine for Benchdog Authz, with a sync of the
  policy tuples. `@benchdog-ts/authz` gets `celCondition`, the CEL writer that the Cerbos and
  OpenFGA engines use.
- 528b975: Add the authz stores: `AuthzStore` (grants, dashboard roles and the authz audit chain of SPEC
  11.10) with `MemoryGrantStore`, `PrismaAuthzStore` (`@benchdog-ts/authz-prisma`) and the
  Drizzle stores for PostgreSQL, MySQL and SQLite (`@benchdog-ts/authz-drizzle`).

### Patch Changes

- ee78ba6: The homepage and the docs links are now on https://ember-workbench.dev/.
- Updated dependencies [ee78ba6]
- Updated dependencies [08a3493]
- Updated dependencies [a701e36]
- Updated dependencies [722e9a1]
- Updated dependencies [6f6f262]
- Updated dependencies [1ade7f3]
- Updated dependencies [9a55981]
- Updated dependencies [a4200c8]
- Updated dependencies [c114dcb]
- Updated dependencies [4bd67f8]
- Updated dependencies [e0d4f1a]
- Updated dependencies [cb5396b]
- Updated dependencies [4c938cb]
- Updated dependencies [288a2f7]
- Updated dependencies [6a8b743]
- Updated dependencies [3d00e32]
- Updated dependencies [565b1ac]
- Updated dependencies [16144b6]
- Updated dependencies [b33abdd]
- Updated dependencies [93c15c8]
- Updated dependencies [ffea34f]
- Updated dependencies [40f0a51]
- Updated dependencies [4039f6a]
- Updated dependencies [819359d]
  - @benchdog-ts/core@0.6.0
