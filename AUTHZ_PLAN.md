# Benchdog Authz: plan

Benchdog Authz gives RBAC, ABAC and user management to the **host application**. "Host
application" is the app that uses Benchdog (an Express, Rails, Django or Next.js app, an Ember
front end, and others). Authz answers "can this user do this action on this resource" for the
resources of the host app, for example an invoice or a project.

Benchdog Authz does not make its own login, its own tokens or its own policy engine. Identity
comes from the auth library that the host already uses (Auth0, OIDC, Clerk, WorkOS, Supabase,
Firebase). Decisions come from an existing policy engine (Casbin, Cerbos, OPA, OpenFGA). Benchdog
gives one contract, adapters for each target, a grant store, the dashboard, the audit log and the
conformance vectors.

- Repo: `ember-workbench/benchdog`, in the same monorepo as the flags. Authz packages are siblings of
  the flag packages. They are not flags (decision 6).
- Base plan: [the plan page](docs/prd/2026-12-01-benchdog-plan/index.html). The baselines, repo template, release tools and
  site rules in that plan apply here too.
- Execution: a remote Claude Code session (cloud) builds the phases. See "Remote execution".

## Decisions (from the 20-question intake, 2026-12-03)

The first four questions assumed that the users were the Benchdog dashboard operators. Joe then
said: "RBAC and ABAC for hosted application not for bench dog, it should have adapters for all of
the target applications." The answers below are in that frame.

**Scope and model**

1. Users: the users of the host app. The flag-evaluation actor model does not change.
2. Source of truth for users: the identity provider (IdP) or the host app. Benchdog keeps no
   user table. It keeps only grants, keyed by the subject id.
3. Roles: named permissions (`invoice.read`, `invoice.approve`), and roles that are sets of
   permissions. The host declares built-in roles in code. Admins can add custom roles.
4. ABAC attributes: resource tags and owner team, environment properties, user claims (IdP
   groups, org, department, MFA level from `acr`/`amr`), and context and time (change windows,
   freeze periods, IP range).

**Targets and engines**

5. Adapters for all targets in the first release line:
   - TS servers: Express, Fastify, Hono, NestJS, Next.js, Remix.
   - Rails and Django (then FastAPI and Flask).
   - Front ends: Ember, React, Vue, Svelte. They show or hide UI from decisions that the server
     sends. They never enforce.
   - Workers: Sidekiq, ActiveJob and Celery. The job carries the principal.
6. Authz packages are siblings of the flag packages. They share the host adapters, the store
   connections, the audit log and the dashboard. An authz decision is not a flag.
7. Policy engines behind one engine port: Casbin, Cerbos, OPA (Rego) and OpenFGA (ReBAC). Casbin
   is the default because it runs in process with no server.
8. Identity providers: Auth0, generic OIDC (Okta, Entra ID, Keycloak, Google, Cognito), Clerk,
   WorkOS, Supabase and Firebase.

**Identity and grants**

9. Each target uses the auth library that is native to its stack. Benchdog reads the signed-in
   user and the claims. It does not do the login flow.
   - Node: Auth.js, Passport, `express-openid-connect`, `@auth0/nextjs-auth0`, `@clerk/*`,
     `@workos-inc/authkit-*`, or a bearer token checked with `jose`.
   - Ruby: OmniAuth (`omniauth-auth0`, `omniauth_openid_connect`), Devise, Rodauth, or a bearer
     token checked with the `jwt` gem.
   - Python: `django-allauth`, `mozilla-django-oidc`, Authlib, or a bearer token checked with
     PyJWT.
10. Grants come from two sources, merged: IdP claims (Auth0 roles and `permissions`, Clerk and
    WorkOS org roles, OIDC `groups`) through a claim mapper, and grants that the dashboard writes
    to the Benchdog store.
11. Grant scope: global, one tenant (Auth0 Organizations, Clerk and WorkOS orgs, or a host tenant
    id), or one resource instance.
12. User management, all in the first release line:
    - Dashboard pages: users, their effective permissions, and grant or revoke of roles.
    - Invite, block and delete through the IdP management APIs.
    - SCIM and directory sync through the IdP or WorkOS Directory Sync. Benchdog does not run a
      SCIM server.
    - Embeddable components (Ember and React) that a host puts in its own admin area: a member
      list and a role picker.

**Policies, data and audit**

13. Permissions and base policies are in code, in the host repo. Role definitions and grants can
    also change in the dashboard, with the existing approvals and audit log.
14. "List only what I can see": each ORM adapter turns a query plan into a filter. The engines
    make the plan by partial evaluation (Cerbos `PlanResources`, OPA partial evaluation, OpenFGA
    `ListObjects`, Casbin filtered policy).
15. Dogfood: the Benchdog dashboard and admin API use Authz for their own checks. The current
    `roleFor` hook stays as a shim, so current hosts do not break.
16. Audit: policy, role and grant changes go to the hash-chained audit log. Denials are recorded
    (sampled and rate-limited). All decisions can go to a log sink (OpenTelemetry). An explain
    trace ("why allowed, why denied") shows in the dashboard and the Jig panel.

**Delivery**

17. Parity: a new SPEC section and shared JSON vectors. Every core and every engine adapter must
    pass them.
18. Machine clients: OAuth client credentials from the IdP (Auth0 M2M, Clerk and WorkOS API
    keys). Token scopes map to permissions. Benchdog does not make tokens.
19. Tests: CI uses local stand-ins (Keycloak or `mock-oauth2-server`, and Cerbos, OPA and OpenFGA
    containers). Live tests against real Auth0, Clerk and WorkOS tenants are opt-in and need
    secrets.
20. Delivery: this plan, then all phases with draft PRs and no check-ins, in a remote session.
    Site, guide, harnesses and Jig stories are part of the work.

## Design

### The contract

All three languages have the same types. The names below are the TS names. Ruby and Python use
their own case style.

```ts
/** Who asks. Made by an identity adapter from the host's signed-in user or a bearer token. */
interface Principal {
  id: string // IdP subject, or host user id
  kind: 'user' | 'service' // 'service' for M2M tokens (decision 18)
  tenant?: string // org id, if there is one
  roles: string[] // after the merge of claims and store grants
  attributes: Record<string, unknown> // claims and host attributes, for ABAC
}

interface Resource {
  kind: string
  id?: string
  tenant?: string
  attributes: Record<string, unknown>
}

interface Decision {
  allow: boolean
  reason: 'ALLOW' | 'DENY' | 'NO_MATCH' | 'ERROR'
  policy?: string // the policy or rule that decided
  trace?: ExplainStep[] // only when explain is on
}

interface IdentityAdapter<HostUser> {
  principalFrom(input: HostUser | { token: string }): Promise<Principal | null>
}

interface PolicyEngine {
  check(p: Principal, action: string, r: Resource, ctx?: Context): Promise<Decision>
  checkMany(p: Principal, checks: Check[], ctx?: Context): Promise<Decision[]>
  plan(p: Principal, action: string, kind: string, ctx?: Context): Promise<QueryPlan>
}

interface GrantStore {
  grantsFor(subject: string, tenant?: string): Promise<Grant[]> /* write */
}
interface DirectoryAdapter {
  list
  get;
  invite
  block
  unblock
  remove
  setIdpRoles
}
```

`QueryPlan` is a small neutral tree: `always`, `never`, or a condition (`eq`, `in`, `and`, `or`,
`not` on resource fields). It is not a policy language. It is the output format that each engine
adapter makes from its own partial evaluation, and that each ORM adapter reads. The vectors fix
its shape.

### The flow of a check

1. The host's auth library signs the user in (decision 9).
2. The identity adapter makes a `Principal`. The claim mapper reads roles, org and attributes from
   the claims. The grant store adds the grants from the dashboard (decision 10).
3. The host calls `can(principal, action, resource)` directly, or through the adapter for its
   framework (middleware, guard, decorator, concern, view helper).
4. The engine adapter asks the engine. The decision goes to the audit and log sinks (decision 16).
5. For a list, the host calls `scope(principal, action, kind)`. The ORM adapter turns the plan
   into a `where`.

### Built-in model

Each engine adapter ships a default model, so a host can start with no policy files:

- Casbin: an RBAC model with domains (tenant) and an ABAC matcher on `r.sub.attributes` and
  `r.obj.attributes`. The policy rows come from the grant store through a Casbin adapter.
- Cerbos: a derived-roles and resource-policy template. Grants go in as principal attributes.
- OPA: a Rego package `benchdog.authz` with the same rules. Data comes from the grant store.
- OpenFGA: a model with `tenant`, `role` and resource types. Grants become tuples, and a
  sync writes them.

The host can replace each default with its own model or policies. The vectors test the default
models.

### Dogfood

The dashboard permissions are: `flag.read`, `flag.write`, `flag.kill`, `flag.promote`,
`approval.approve`, `audit.read`, `segment.write`, `authz.role.write`, `authz.grant.write`,
`authz.user.manage`, `observe.read`, `observe.write` and `observe.admin`. The four current roles become built-in roles with these permissions. The
`roleFor(user, env)` hook stays. When a host gives `roleFor`, a shim turns its answer into a
grant scoped to the environment. The 23 admin API contract tests must pass with no change.

### Package layout

```
spec/                     SPEC section 11 "Authz", schema/authz/*.json, vectors/authz/{decide,plan,claims,merge}
packages/
  authz                   core: Principal, merge, can/scope, engine and identity ports, explain, memory grant store
  authz-casbin            authz-cerbos  authz-opa  authz-openfga
  identity-oidc           JWT/JWKS (jose) + claim mapper; base for the others
  identity-auth0          identity-clerk  identity-workos  identity-supabase  identity-firebase
  directory-auth0         directory-clerk  directory-workos  directory-supabase  directory-firebase
  authz-prisma            authz-drizzle   (QueryPlan → where; grant store tables)
  express, fastify, hono, nestjs, next, remix   new subpath export "./authz"
  ember, react, vue, svelte                     new subpath export "./authz"
  dashboard               Users, Roles, Grants, Explain pages
  authz-elements          embeddable member list and role picker (Ember + React builds)
ruby/
  benchdog-authz          core, engine ports, identity mappers, directory adapters
  benchdog-rails          Authz concern, view helpers, ActiveRecord scope, OmniAuth/Devise/Rodauth readers
  benchdog-sidekiq        principal in the job payload; ActiveJob in benchdog-rails
python/
  benchdog-authz          core; extras [casbin] [cerbos] [opa] [openfga] [auth0] [clerk] [workos] ...
  benchdog-django         auth backend, decorators, DRF permission class, Q filter, allauth/mozilla-oidc readers
  benchdog-fastapi        benchdog-flask  benchdog-celery
```

Each engine and IdP is a separate package (npm, gem) or an extra (PyPI). A host installs only
what it uses.

### Known limits of the libraries

| Engine  | TS                                      | Ruby                         | Python        | Plan source                  |
| ------- | --------------------------------------- | ---------------------------- | ------------- | ---------------------------- |
| Casbin  | `casbin` (node-casbin)                  | `casbin-ruby` (less active)  | `pycasbin`    | filtered policy + matcher    |
| Cerbos  | `@cerbos/grpc`, `@cerbos/http`          | `cerbos`                     | `cerbos`      | `PlanResources`              |
| OPA     | HTTP API, `@open-policy-agent/opa-wasm` | HTTP API                     | HTTP API      | partial evaluation (Compile) |
| OpenFGA | `@openfga/sdk`                          | no official SDK: HTTP client | `openfga-sdk` | `ListObjects`                |

Phase A0 checks each row against the current releases before code uses it.

**A0 check (2026-12-03).** Current releases:

- TS: `casbin` 5.51.1, `@cerbos/grpc` 0.29.4, `@cerbos/http` 0.30.3,
  `@open-policy-agent/opa-wasm` 1.10.0, `@openfga/sdk` 0.9.8, `jose` 6.2.19.
- Ruby: `casbin-ruby` 1.1.1 (last release 2023-08-24), `cerbos` 0.14.0, `jwt` 3.3.2,
  `omniauth-auth0` 3.2.0, `omniauth_openid_connect` 0.8.2.
- Python: `casbin` (pycasbin) 1.43.0, `cerbos` 0.16.1, `openfga-sdk` 0.11.0, `PyJWT` 2.15.1.
- Servers (Docker): OPA 1.23.0, Cerbos 0.58.0, OpenFGA v1.23.0, `mock-oauth2-server` 7.0.2.

Gap: `casbin-ruby` has had no release for more than two years. Choice: the Ruby Casbin adapter
tries `casbin-ruby` first in A10. If it fails the vectors, the adapter uses a thin port of the
default matcher, and the gap goes in "Changes to the plan".

**Names (checked 2026-12-03).** All are free:

- npm (`@benchdog-ts/*`): `authz`, `authz-casbin`, `authz-cerbos`, `authz-opa`, `authz-openfga`,
  `identity-oidc`, `identity-auth0`, `identity-clerk`, `identity-workos`, `identity-supabase`,
  `identity-firebase`, `directory-auth0`, `directory-clerk`, `directory-workos`,
  `directory-supabase`, `directory-firebase`, `authz-prisma`, `authz-drizzle`, `authz-elements`.
  A new npm name publishes once through `bootstrap-publish.yml`. That is a step for Joe.
- RubyGems: `benchdog-authz`, `benchdog-sidekiq`.
- PyPI: `benchdog-authz`, `benchdog-fastapi`, `benchdog-flask`, `benchdog-celery`.

## Phases (one PR each; main stays green; test first)

Each phase is a draft PR, stacked on the one before. Each phase writes the failing tests first
(vectors, contract tests, harness tests), then the code.

### A0: Decisions, ADRs and names

- ADRs in `docs/adr/`: 0101 host authz is a sibling of flags; 0102 engine port and `QueryPlan`;
  0103 identity through native auth libraries; 0104 grant merge order; 0105 dogfood with the
  `roleFor` shim; 0106 remote execution and test infra.
- Check the npm, RubyGems and PyPI names in the layout. Record them here.
- Check the library table above. Record versions and any gap.
- Add Keycloak (or `mock-oauth2-server`), Cerbos, OPA and OpenFGA as CI services.

### A1: Spec and vectors

- SPEC section "Authz": the types, the merge order (claims, then store; deny wins), scope rules
  (global, tenant, resource), the ABAC context, the `QueryPlan` grammar, explain steps.
- Vectors: `decide` (principal, action, resource, context → allow and reason), `plan` (→ plan
  tree), `claims` (raw token claims for each IdP → principal), `merge` (claims + grants → roles).

### A2: TS core and Casbin

- `@benchdog-ts/authz`: types, `can`, `canMany`, `scope`, merge, explain, memory grant store.
- `@benchdog-ts/authz-casbin`: default model, grant store adapter, plan from filtered policy.
- Must pass all `decide`, `plan` and `merge` vectors.

### A3: TS engines

- `authz-cerbos`, `authz-opa`, `authz-openfga`, each with the default model and a sync from the
  grant store where the engine needs one (OpenFGA tuples, OPA data).
- All pass the same vectors against the CI containers.
- Split into three PRs: **A3a** OPA, **A3b** Cerbos, **A3c** OpenFGA.

### A4: TS identity and M2M

- `identity-oidc` (JWKS cache, `iss`/`aud`/`exp` checks with `jose`, claim mapper config).
- `identity-auth0`, `identity-clerk`, `identity-workos`, `identity-supabase`, `identity-firebase`:
  claim mappers and readers for the native host libraries.
- M2M: `client_credentials` tokens become `kind: 'service'` principals with scopes as permissions.
- Must pass the `claims` vectors. Live tests run when `BENCHDOG_LIVE_<IDP>_*` secrets exist.
- Split into two PRs: **A4a** `identity-oidc` and M2M, **A4b** the five IdP packages and the
  readers for the host libraries.

### A5: TS hosts

- `./authz` in Express, Fastify, Hono, NestJS (a guard and a `@Can()` decorator), Next.js (route
  handler and server action helpers) and Remix (loader and action helpers).
- One shared host contract suite (like `api-tests`): 401 with no principal, 403 with a deny, the
  principal on the request, `scope` on a list route.

### A6: Grant store, admin API and audit

- Grant tables in `authz-prisma` and `authz-drizzle`, and the same tables in the other stores.
- Admin API routes: roles, grants, effective permissions, explain, directory actions.
- Role and grant changes use approvals on protected scopes, and write to the audit log.
- Denials and decisions go to the sinks. OpenTelemetry spans for each check.
- Extend `api-tests` with the authz routes.
- Split into two PRs: **A6a** the authz store (SPEC 11.10, `authz-prisma`, `authz-drizzle`),
  **A6b** the admin API routes, the approvals and the sinks.

### A7: Query filters

- `authz-prisma` and `authz-drizzle` turn a `QueryPlan` into a `where`. Test them against
  Postgres, MySQL and SQLite with the `plan` vectors.

### A8: Dashboard and dogfood

- Pages: Users (from the directory adapter or a host `listUsers` hook), Roles, Grants, Explain.
- The dashboard and the admin API use Authz for their own checks. The `roleFor` shim stays.
- The 23 admin API contract tests pass with no change. Harness tests for each new page.

### A9: Front ends and embeddable components

- Ember: `can` helper, `<Can>` component, route guard. React, Vue and Svelte: the same ideas in
  their own style. Decisions come from the server with the page (as the flag values do).
- `authz-elements`: member list and role picker, built for Ember and React.
- Jig panel: switch the principal and see the explain trace for a story.
- Split into two PRs: **A9a** the `./authz` subpaths of the front ends, **A9b**
  `authz-elements` and the Jig panel.

### A10: Ruby and Rails

- `benchdog-authz` gem: core, four engines, identity mappers, directory adapters. Must pass all
  vectors.
- `benchdog-rails`: controller concern (`authorize!`, `can?`), view helpers, ActiveRecord scope
  from a plan, readers for OmniAuth, Devise and Rodauth, ActiveJob principal.
- `benchdog-sidekiq`: principal in the job payload, check in a server middleware.
- Split into three PRs: **A10a** the gem core (vectors, claims, store, filter), **A10b** the four
  engines in Ruby, **A10c** Rails and Sidekiq.

### A11: Python, Django, FastAPI, Flask and Celery

- `benchdog-authz` package with extras. Must pass all vectors.
- `benchdog-django`: auth backend (`has_perm`), decorators, a DRF permission class, a `Q` filter
  from a plan, readers for `django-allauth` and `mozilla-django-oidc`.
- `benchdog-fastapi` (dependency), `benchdog-flask` (decorator), `benchdog-celery` (principal in
  task headers).

### A12: Directory and SCIM

- `directory-*` adapters in all three languages: list, invite, block, remove, set IdP roles.
- WorkOS Directory Sync and IdP SCIM events update the grant store through a webhook route. The
  webhook checks the signature with the vendor library.
- Generic OIDC has no directory API. Its user list comes from the host hook.

### A13: Site, guide and release

- Guide pages: concepts, a quick start for each target, each engine, each IdP, the vectors,
  the dogfood shim. Every example uses the harnesses.
- Marketing site section for Authz. Workbench site tool card update.
- Release with the `oss-release` script (npm, gems, wheels), as the base plan says.

### A14: Ember router and app adapters

Joe asked for this phase (2026-12-03). It comes after A13, as the last PR of the stack. A9 has
only the basic Ember `can` helper, `<Can>` component and route guard. A14 makes Ember a full
adapter target. Ember checks control only the UI. The server still enforces (decision 5).

- An `authz` service: the current principal and the decisions from the server, tracked, so the
  templates update. It refreshes when the session changes (sign in, sign out, org switch).
- Session bridges to the Ember and SPA auth libraries, not a Benchdog login: ember-simple-auth
  (with its OIDC and OAuth2 authenticators), `@auth0/auth0-spa-js`, `oidc-client-ts`,
  `@clerk/clerk-js`, and the Supabase and Firebase web SDKs. A bridge gives the token and the
  sign-in state to the `authz` service.
- Router integration: a route declares what it needs (permission, resource from the params or
  the model, tenant). One guard on the router service (`routeWillChange`) checks each
  transition: nested routes, transitions that change only query params, and Ember engines. On a
  deny it goes to a route that the host sets (sign-in when there is no principal, a forbidden
  route when the principal is denied). It keeps the target transition, and retries it after the
  sign-in.
- Link and menu helpers: `can-visit` is true when the guard allows a route name with its models.
- Data layer: a WarpDrive / ember-data request handler and a plain `fetch` wrapper. They add the
  token. A 401 starts the sign-in flow. A 403 goes to the forbidden route or sends an event.
- Test support: `setupAuthz`, `signInAs(principal)`, a fake session bridge, and harnesses with
  the harnessed package, so that the tests read the same in QUnit, Playwright and Jig. Jig
  stories for the components, and a guide page for the router setup.
- A test-app scenario in `test-apps/ember` checks the guard, the redirect and the retry,
  `can-visit`, and the 401 and 403 handling.

## Remote execution

A remote Claude Code session (cloud) does phases A0 to A14. It has no access to this machine,
so all context must be in the repo.

**Before the launch (local, one time)**

1. Push this plan on `feature/joe/authz-plan` and open it as a draft PR.
2. In the cloud environment for `ember-workbench/benchdog`, give push access to the repo, and add the
   optional live-test secrets: `BENCHDOG_LIVE_AUTH0_DOMAIN`, `_CLIENT_ID`, `_CLIENT_SECRET`, and
   the same for Clerk and WorkOS. With no secrets, the live tests skip and CI still passes.
3. Make sure that the cloud image has Node 22.12+, pnpm 11, Ruby 3.3+, Python 3.11+ and Docker
   (for the engine and IdP containers). If Docker is not there, the session runs the container
   tests only in GitHub Actions and says so in each PR.

**Rules for the remote session**

- Read `CLAUDE.md`, `CONTRIBUTING.md`, `docs/prd/2026-12-01-benchdog-plan/index.html` and this file first.
- The token push command in `CLAUDE.md` is for Joe's machine only. In the cloud, push with the
  GitHub access of the session.
- One phase is one draft PR, stacked on the PR before it. Branch names:
  `feature/joe/authz-a<N>-<slug>`.
- Test first. Run the full gate from `CONTRIBUTING.md` before each push. Put the pass and fail
  counts in the PR body.
- Do not merge, tag or publish. Do not change a decision in this file without a note in the PR
  and in "Changes to the plan" below.
- Write all text in ASD-STE100 Simplified Technical English.
- At the end, report the PR list and the one release command from the `oss-release` skill.

**Launch brief** (paste into the remote session)

> In `ember-workbench/benchdog`, check out `feature/joe/authz-plan`. Read `CLAUDE.md`,
> `CONTRIBUTING.md`, `docs/prd/2026-12-01-benchdog-plan/index.html` and `AUTHZ_PLAN.md`. Do phases A0 to A14 of
> `AUTHZ_PLAN.md` in order, with no check-ins. Follow its "Rules for the remote session". Each
> phase is one stacked draft PR. When all phases are done, reply with the PR list and the release
> command.

## Risks and open items

- **Size.** 4 engines × 6 IdPs × about 20 targets × 3 languages. The vectors and the host
  contract suite keep it correct. If a phase gets too large, split it (A3a, A3b) and record it.
- **casbin-ruby** is less active than the TS and Python ports. If it fails the vectors, the Ruby
  Casbin adapter can call the Casbin model through a thin port of the matcher, or Ruby can default
  to Cerbos. Record the choice in A0.
- **OpenFGA in Ruby** has no official SDK. Use its HTTP API through a small client made from the
  OpenAPI file.
- **Plans differ by engine.** Not every policy can become a query filter. When an engine returns
  a condition that the plan grammar cannot hold, `scope` throws, and the host must check each
  record. The vectors mark these cases.
- **Claim shapes change.** Each IdP mapper pins the claim names it reads. The `claims` vectors use
  real token shapes from each vendor's docs, with the docs URL and date.
- **Remote limits.** The cloud session can lack Docker or the secrets. Those tests then run only
  in GitHub Actions. The PR body must say which tests did not run in the session.

## Changes to the plan

- A0 (2026-12-03): the work ran on Joe's machine, not in a cloud session. Docker was there, so
  the container tests ran in the session. The session could not push: the active GitHub
  account (`joegaudet-casefleet`) has no write access to `ember-workbench/benchdog`, and the session
  did not get permission to use the `joegaudet` token. The phase branches stayed local.
- A0: the admin API contract suite has 38 tests, not 23 (a run against the two Ruby hosts gives
  76). The A8 rule stays: all of them pass with no change.
- A0: Authz has its own spec version, `spec/AUTHZ_VERSION` (ADR 0102). The flag `spec/VERSION`
  does not change.
- A1: `Principal` has an optional `permissions` list (permission patterns given directly, for
  example from M2M token scopes). The decision order puts them after roles (SPEC 11.5).
- A1: the engine gets the principal with the effective roles for the target. Thus the engines
  do not see grant scopes (ADR 0104, SPEC 11.4).
- A1: the vectors do not use the `unsupported` field yet. A3 adds it where an engine cannot
  express a case.
- A2: `GrantStore.grantsFor(subject)` has no `tenant` argument. The core filters the scopes, so
  a store returns all grants of the subject.
- A2: the Casbin default model has no domains. The core gives Casbin the effective roles for the
  tenant (ADR 0104), so a domain adds nothing. Casbin matches the permission (`keyMatch`), the
  roles and the decision order (priority effect). The ABAC conditions run in the registered
  function `bdWhen`, not in a Casbin matcher expression, because a Casbin expression cannot keep
  the "missing is null" rule of SPEC 11.3.
- A2: a private package `@benchdog-ts/authz-tests` runs the vectors against any engine.
- A3 (2026-12-03): A3 is three PRs: A3a (OPA), A3b (Cerbos) and A3c (OpenFGA).
- A3a: Joe added phase A14 (Ember router and app adapters). It is the last PR of the stack,
  after A13.
- A3a: the OPA engine uses the OPA HTTP API, not `@open-policy-agent/opa-wasm`. The plan needs
  partial evaluation (`/v1/compile`), and the Wasm build cannot do it. A host can still put the
  generated module (`regoModule`) in its own bundle.
- A3a: OPA needs no grant sync. The core gives each engine the effective roles (ADR 0104), so
  the policy is the only data. It is in the generated module, not in `data`.
- A3a: the OPA plan reads the decision order from the package (`rows`), and gets the condition
  of each rule from OPA partial evaluation. The core then joins the rows (`planFromRows`), as for
  Casbin.
- A3a: in the cloud session, Docker needed a manual `dockerd` start. The proxy blocks the
  `ghcr.io` image downloads, so Cerbos and `mock-oauth2-server` could not come from `ghcr.io`.
  OPA and OpenFGA come from Docker Hub.
- A3b: the Cerbos engine uses one Cerbos resource kind (default `benchdog`) for all Benchdog
  kinds. The permission `<kind>.<action>` is the Cerbos action `<kind>:<action>`, so the
  pattern `invoice.*` is the Cerbos wildcard `invoice:*`. Thus one policy holds all kinds, and a
  role with `*` covers a kind that the policy does not name.
- A3b: `cerbosPolicies` writes two resource policies: the decision policy and an explain policy
  (`<kind>_explain`). Cerbos stops at the first rule that decides, so the rule outputs of the
  decision policy cannot give the first name in sorted order (SPEC 11.5). The one rule of the
  explain policy lists all the names that match.
- A3b: the Cerbos adapter puts the tenant, the direct permissions, the permission of the check
  and the context in attributes with the `bd_` prefix. CEL has no `context` and no action
  variable. A host attribute must not use these names.
- A3b: `scripts/authz-services.sh` reads `BENCHDOG_CERBOS_IMAGE` and `BENCHDOG_OIDC_IMAGE`. The
  cloud session used `cerbos/cerbos:0.58.0` from Docker Hub, because the proxy blocks `ghcr.io`.
- A3c: the OpenFGA sync writes the model and the policy tuples (role permissions and rules), not
  the grants. The core gives the effective roles (ADR 0104), so the roles and the direct
  permissions of the principal are contextual tuples of each check.
- A3c: OpenFGA cannot report the deciding rule. The adapter declares this, and a decision has
  no `policy` (SPEC 11.5).
- A3c: OpenFGA has no partial evaluation, and `ListObjects` gives only ids. The default model has
  no resource objects, so the plan does not call `ListObjects`. The plan is `always` or `never`
  when no rule that reads the resource can change the result. Otherwise it throws
  `UnsupportedPlanError`. The 7 plan vectors with a condition plan have
  `unsupported: ["openfga"]`, and SPEC 11.9 now says that a plan case can have `unsupported`.
  The results of the vectors do not change, so `AUTHZ_VERSION` stays 1.
- A4 (2026-12-03): A4 is two PRs: A4a (`identity-oidc`, the token check and M2M) and A4b (the
  five IdP packages and the host library readers).
- A4a: an identity adapter takes `{ token }` or `{ claims }` (claims that a host library
  already checked). A token that does not pass the check gives `null`, not an error.
- A4a: the cloud session ran `mock-oauth2-server` 7.0.2 from its Maven Central jars (the proxy
  blocks the `ghcr.io` image). The claims vectors still say that Keycloak `realm_access.roles`
  is not checked against a real Keycloak token: the proxy also blocks `quay.io`.
- A4b: the readers for the host libraries are plain functions on the shapes of those libraries
  (`fromNextjsAuth0`, `fromExpressOpenidConnect`, `fromClerkAuth`, `fromAuthKit`,
  `fromSupabaseClaims`, `fromFirebaseIdToken`, `fromAuthJsToken`, `fromPassportUser`). The
  identity packages do not depend on those libraries.
- A4b: `pnpm test:authz-live` runs the live IdP tests (Auth0 M2M, a Clerk session token and a
  WorkOS AuthKit token). With no `BENCHDOG_LIVE_<IDP>_CLIENT_SECRET`, the test files are not
  included. The CI job `authz live` runs them with the repository secrets. Clerk also needs
  `BENCHDOG_LIVE_CLERK_DOMAIN` (the Frontend API host).
- A5: `@benchdog-ts/authz` is an optional peer dependency of each host package, so the flag
  hosts get no new runtime dependency (ADR 0101). The shared check (`authorize`, `deniedBody`)
  is in the core. The host contract (`authzHostContract` in `@benchdog-ts/authz-tests/host`)
  also checks that a failed check gives 403 with `reason: ERROR`.
- A6 (2026-12-03): A6 is two PRs: A6a (the authz store and its audit) and A6b (the admin API,
  the approvals and the sinks).
- A6a: the authz audit is its own hash chain (`environment: "authz"`, actions `authz.role.*` and
  `authz.grant.*`), defined in SPEC 11.10 with the entry format and hash rules of section 8. The
  flag spec (section 8, `spec/VERSION`) does not change (ADR 0101). The vectors are in
  `vectors/authz/audit.json`, from `tools/audit-vectors.py`. No result of a check changes, so
  `AUTHZ_VERSION` stays 1.
- A6a: `@benchdog-ts/authz` depends on `@benchdog-ts/core` for the canonical JSON of the audit
  chain (decision 6: the families share the audit log).
- A6a: the "other stores" of the plan: the TS store packages are Prisma and the new
  `authz-drizzle`. There is no Drizzle flag store yet, and Redis is a cache, not a store. The
  Ruby and Python stores come with A10 and A11.
- A6a: `authz-drizzle` supports PostgreSQL, MySQL and async SQLite drivers (libSQL, Turso, D1).
  better-sqlite3 cannot run an async transaction.
- A6b: the authz admin routes are in `@benchdog-ts/admin-api/authz` (`authzAdmin()`), and
  `createAdminApi({ authz })` sends `/authz/*` to them. Thus the admin API gets no new runtime
  dependency (ADR 0101). The routes are in `spec/openapi.yaml` with the tag `authz`.
- A6b: until A8, the authz routes use the flag roles: read with any role, write with `admin` in
  one environment or more, approve with `approver` or `admin`. A host can give `can()`.
- A6b: authz approvals have their own store (`AuthzApprovalStore`), because the flag
  `ApprovalStore` keeps flag changes. The four-eyes rule is the same.
- A6b: the authz admin contract is a separate suite (`@benchdog-ts/authz-tests/admin`), not in
  `api-tests`, so the Ruby and Python hosts do not fail before A10 and A11 add Authz.
- A6b: explain uses the reference decision (`memoryEngine` with explain) on the code policy and
  the store roles. The directory actions come with A12.
- A7: one null-safe filter builder in the core (`buildFilter`): it pushes the negations down
  and gives each comparison the SQL form that keeps the SPEC 11.3 null rules (SQL has
  three-valued logic). The Prisma and Drizzle filters use it. A plan that compares two columns,
  or `in` with a column as the list, throws `UnsupportedPlanError`.
- A7: the filter tests run the 16 `plan` vectors (with the reference plan of the core) and 14
  null cases on SQLite in `pnpm test`, and on PostgreSQL and MySQL in `pnpm test:databases`.
- A8: the admin API checks each route with a dashboard permission (ADR 0105). With no Authz,
  the role of `roleFor` must have the permission (`DASHBOARD_ROLES`), with the same messages as
  before. With `authz: authzAdmin(...)`, the check goes through Authz: the `roleFor` shim gives
  a grant for the environment (the tenant), the optional `dashboardGrants` join it, and deny
  wins. The 38 admin API contract tests pass with no change, with and without the dogfood.
- A8: `/me` keeps its body (the contract checks it exactly), so the dashboard reads its
  permissions from the new `GET /authz/me`. `GET /authz/users` gives the users of the host
  hook (`listUsers`) or the subjects of the grants, until the directory adapters of A12.
- A8: the Access pages (Users, Roles, Grants, Explain) show only when the host has Authz. Their
  tests use harnesses from `@harnessed-ts/core` and `@harnessed-ts/ember` (0.10.0). The
  harnesses use getters, not standard decorators, because the dashboard compiles legacy
  decorators and type-checks with `experimentalDecorators`.
- A9 (2026-12-03): A9 is two PRs: A9a (the front-end subpaths) and A9b (`authz-elements` and
  the Jig panel).
- A9a: the server sends the decisions with the page as a `DecisionsPayload`
  (`decisionsFor(authz, principal, checks)`): a map from `action:kind[:id]` to allow. The
  browser `AuthzClient` reads it: the decision for the id, else for the kind, else no. The
  Ember service reads it from `<script type="application/json" id="benchdog-authz">`.
- A9a: the Ember `authz` service is not added to every app (no app re-export), so an app with
  no Authz loads nothing. The host adds a one-line `app/services/authz.ts`.
- A9b: `authz-elements` has the framework-free client and the React components. The Ember
  `<MemberList>` is in `@benchdog-ts/ember/authz`, because an Ember component needs the v2
  addon build of that package.
- A9b: the Jig panel waits. `@jig-ts/core` 0.2.0 has no public panel API (the panels are built
  in), as the base plan says for the flags panel. The Jig stories come with A14.
- A10 (2026-12-03): A10 is three PRs: A10a (the `benchdog-authz` core), A10b (the engines) and
  A10c (Rails and Sidekiq).
- A10a: the Ruby core uses JSON-shaped hashes with string keys (as the Ruby flag core does). It
  uses `Benchdog::Audit` of the `benchdog` gem for the authz audit chain.
- A10b: the Ruby OPA, Cerbos and OpenFGA engines use plain HTTP (`net/http`), with no vendor
  gem. They make the same Rego module, Cerbos policies and OpenFGA model and tuples as the TS
  engines (the same bytes for the vector policies). The calls are synchronous.
- A10b: the Casbin engine uses `casbin-ruby` (1.1.1). The gem is not in the gemspec: a host that
  uses Casbin adds it. The engine turns off the decision log of its own enforcer.
- A10b: `.rubocop.yml` of `benchdog-authz` sets `Layout/LeadingCommentSpace:
AllowRBSInlineAnnotation`. A10a lost its Steep `#:` annotations to RuboCop autocorrect; A10b
  puts them back.
- A10c: the Rails Authz code is in `benchdog-rails` (`require "benchdog/rails/authz"`), with no
  runtime dependency on `benchdog-authz` in the gemspec: a flag-only app loads none of it. The
  Rails test app runs the TS authz host contract (`authzHostContract`) with the same fixture.
- A10c: Steep in `benchdog-rails` checks only the files with no Rails DSL, as before. The Authz
  module is Rails DSL, so its specs and the contract test it.
- A10c: `.rubocop.yml` of the new `benchdog-sidekiq` gem sets the same
  `AllowRBSInlineAnnotation`.
- A11 (2026-12-03): A11 is three PRs: A11a (the `benchdog-authz` Python core), A11b (the
  engines) and A11c (Django, DRF, FastAPI, Flask and Celery).
- A11a: the Python core uses JSON-shaped dicts (as the Ruby core uses hashes), with typed
  `TypedDict` shapes for mypy. The store and filter contracts are in the package
  (`store_contract`, `filter_contract`), as the Python flag core does for its contracts.
- A11b: the Python OPA, Cerbos and OpenFGA engines use plain HTTP (`urllib.request`), with no
  vendor package, as the Ruby engines do. The Casbin engine uses `pycasbin` (the `casbin` extra).
  The service tests are in `tests/services`; the default `pytest` run leaves them out, and the
  CI services job runs them.
- A11c: Django has the auth backend (`has_perm`; a deny raises `PermissionDenied`, so it wins
  over other backends), view decorators, a DRF permission class (DRF is an extra) and `q_filter`
  (a plan as a `Q`). The auth backend is in its own module, because it needs
  `django.contrib.auth`. FastAPI, Flask, Django views and DRF each pass the TS authz host
  contract. The contract fixture is in `benchdog_authz.host_contract`.
- A11c: `benchdog-celery` puts the principal in the task header `benchdog_principal` (JSON
  text), and `PrincipalTask` runs the task as it.
- A12 (2026-12-03): A12 is two PRs: A12a (the TypeScript `directory-*` packages, the admin
  user routes and the WorkOS Directory Sync webhook) and A12b (the Ruby and Python directory
  adapters).
- A12a: the admin API takes a `directory` adapter. With it, `GET /authz/users` lists the users of
  the IdP, and `/authz/users/...` invites, blocks, unblocks and removes users and sets the IdP
  roles (the new permission `authz.user.manage`). The IdP keeps its own log of these changes, so
  they are not in the authz audit chain. Grant changes from the webhook are in the chain (actor
  `scim:workos`, source `external`).
- A12a: WorkOS has no user ban, so `block` deactivates the organization memberships of the
  user. Clerk and WorkOS roles are organization roles: `setIdpRoles` needs a tenant and one role.
- A12a: the Firebase adapter takes the `Auth` of `firebase-admin` (a structural type), so the
  package does not depend on `firebase-admin`. `@workos-inc/node` is an optional peer of
  `directory-workos`: only the webhook needs it.
- A12a: the only SCIM event source is WorkOS Directory Sync. Auth0, Clerk, Supabase and Firebase
  do not send SCIM group events. Benchdog does not run a SCIM server.
- A12b: the Ruby and Python directory adapters are in `benchdog-authz` (`Benchdog::Authz::Directory`
  and `benchdog_authz.directory`), not in separate gems and packages. They use plain HTTP, so
  they add no runtime dependency. The WorkOS webhook uses the `workos` gem or package to check
  the signature. It is an optional dependency (the Gemfile, and the `workos` extra).
- A12b: there is no Firebase Admin SDK for Ruby, so the Ruby Firebase adapter uses the Identity
  Toolkit REST API with an `access_token` callable. The Python adapter takes the `auth` of
  `firebase_admin` (a structural type), as TS does.
- A12b: the Ruby and Python admin APIs do not have the Authz routes (only TS has them), so the
  adapters are for host code. The `tenant` of an Identity Platform user is in `firebase.tenant`,
  so the Firebase adapters do not write a `tenant` custom claim.
- A13: the guide has one Authz section with 11 pages. The quick starts are one page for each
  language (Node, Rails, Python), not one page for each host, because the hosts of one language
  share one API. `MemberListHarness` (`@benchdog-ts/ember/authz/harnesses`) comes with A13, so
  that the testing page can use it.
- A13: the session does not release. The Workbench site tool card is in another repository; the
  owner updates it. Before the release, the owner sets the new gem and Python versions by hand
  (`benchdog-rails` and `benchdog-django` changed, and `0.1.0` is already on the registries).
- A14: the Ember adapters are in `@benchdog-ts/ember` (`./authz`, `./authz/test-support`,
  `./authz/harnesses`), not in a new package, because the service and the helpers need the v2
  addon build of that package. The session bridges use only the methods that they call
  (structural types), so the package does not depend on the auth libraries.
- A14: a route declares its checks with `@requires(...)`, which puts them in the route info
  metadata (`buildRouteInfoMetadata`). The guard on `routeWillChange` reads them, so they work
  in engines. Checks that need the model run on `routeDidChange`. On a denial the guard starts a
  new transition (it does not call `abort()` first), so `visit` in tests and the first page load
  follow the redirect.
- A14: Jig 0.2.0 has no stable plugin or panel API, and the test app has no Jig shell. The Jig
  stories (`*.story.gts`) use the public `StoryDefinition` type, and a QUnit test runs each
  story (setup, render, `play` with the harness) so that they stay correct. Engines are not in
  the test app: the guard reads full route names and metadata, which engines use too.
- Merge with Observe (2026-12-04): the Authz stack and the Observe stack merge in
  `feature/joe/observe-authz`. The dashboard permissions get `observe.read` (viewer),
  `observe.write` (editor) and `observe.admin` (admin), so each Observe route keeps the role that
  it needed before. The Observe contract now runs with the dogfood too. Its 403 checks test the
  status and the code, not the detail text, because with Authz the text names the permission.
- Merge with Observe: the Access pages use `data-test-*` attributes, the test-id rule of the
  dashboard. The Delete and "Effective permissions" buttons have an `aria-label` with the role or
  the user, and the harness finds them by that name.
