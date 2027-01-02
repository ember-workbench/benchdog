# @benchdog-ts/ember

## 0.10.1

### Patch Changes

- Updated dependencies [488bdfa]
  - @benchdog-ts/core@0.10.1
  - @benchdog-ts/authz@0.10.1
  - @benchdog-ts/authz-elements@0.10.1
  - @benchdog-ts/client@0.10.1

## 0.10.0

### Patch Changes

- Updated dependencies [ddc0ec4]
  - @benchdog-ts/core@0.10.0
  - @benchdog-ts/authz@0.10.0
  - @benchdog-ts/authz-elements@0.10.0
  - @benchdog-ts/client@0.10.0

## 0.9.0

### Patch Changes

- Updated dependencies [0bf046c]
  - @benchdog-ts/authz@0.9.0
  - @benchdog-ts/authz-elements@0.9.0
  - @benchdog-ts/client@0.9.0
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
  - @benchdog-ts/authz@0.8.0
  - @benchdog-ts/authz-elements@0.8.0
  - @benchdog-ts/client@0.8.0

## 0.7.0

### Minor Changes

- 3e0b628: `<BenchdogToolbar>` and `<MemberList>` use Joinery (`@ember-joinery/ember`): a `Checkbox` and a
  `Button` in the toolbar, and a `NativeSelect` in the member list. Joinery stays an optional peer
  dependency, so each component moves to its own entry, as the consent components did. Import
  `BenchdogToolbar` from `@benchdog-ts/ember/toolbar`, not `@benchdog-ts/ember`. Import
  `MemberList` from `@benchdog-ts/ember/authz/member-list`, not `@benchdog-ts/ember/authz`. An app
  that uses one of them must install Joinery. `MemberListHarness` has a new `names()`: the name of each member.

### Patch Changes

- @benchdog-ts/authz@0.7.0
  - @benchdog-ts/authz-elements@0.7.0
  - @benchdog-ts/client@0.7.0
  - @benchdog-ts/core@0.7.0

## 0.6.0

### Minor Changes

- dfee761: Add `@benchdog-ts/authz-elements`: an embeddable member list and role picker (React), on the
  Authz admin routes. `@benchdog-ts/ember/authz` gets the Ember `<MemberList>`.
- a2d3417: Ember Authz adapters: session bridges (ember-simple-auth, Auth0 SPA, oidc-client-ts, Clerk,
  Supabase, Firebase), `authz.connect` and `refresh`, one router guard (`setupRouter` and
  `@requires`) with sign-in, forbidden and retry, the `canVisit` helper, `authzFetch` and a
  WarpDrive request handler, and `@benchdog-ts/ember/authz/test-support` (`setupAuthz`,
  `signInAs`, `signOut`, `fakeSessionBridge`).
- eb34c85: Add the `./authz` subpath to the front-end packages: React (`AuthzProvider`, `useCan`, `<Can>`),
  Vue (`createAuthzPlugin`, `useCan`, `<Can>`), Svelte (`can` and `principal` stores) and Ember
  (the `authz` service, the `can` helper, `<Can>` and `requireCan`). `@benchdog-ts/authz` gets
  `decisionsFor` (on the server) and `AuthzClient` (in the browser).
- 0e5e8fe: Add `@benchdog-ts/ember/authz/harnesses` with `MemberListHarness`, so that tests of the Authz
  member list read the same in QUnit, Playwright and Jig.
- 6f6f262: Add consent and identity (Observe spec 0.3). The core has `initialConsent` and `consentMode`
  (Google Consent Mode v2), and `createTracker` drops events with no analytics consent. The client
  has `createConsent`: the headless consent service with the cookieless mode, GPC, Consent Mode and
  `identify()`. `@benchdog-ts/ember/consent` has `<BenchdogConsentBanner>` and
  `<BenchdogConsentPreferences>` (Joinery), and the `benchdog-consent` service. React and Vue have
  `useConsent`, and Svelte has `consentState`. The admin API takes `privacy` and serves
  `POST /observe/consent`, `POST /observe/identify`, and the export and delete routes
  `/observe/subjects/{subject}`. The Observe stores keep the consent log and the aliases. The
  dashboard has the Consent page and the Data requests page.
- 078246a: Add front-end tracing. RUM has `route()`, `flagChecked()` and `watchMachine()` (Switchyard state
  changes as breadcrumbs). Ember has `instrumentRum(owner, rum)`, with route spans and flag checks
  on the active span, and the `benchdog` service has `onEvaluation()`. React has `useRumRoute`,
  Vue has `instrumentRouter`, and Svelte has `routeSpans`.

### Patch Changes

- ee78ba6: The homepage and the docs links are now on https://ember-workbench.dev/.
- Updated dependencies [4a4206a]
- Updated dependencies [546db37]
- Updated dependencies [d801123]
- Updated dependencies [dfee761]
- Updated dependencies [d1ba5a5]
- Updated dependencies [eb34c85]
- Updated dependencies [d69ac89]
- Updated dependencies [10311c1]
- Updated dependencies [528b975]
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
  - @benchdog-ts/authz@0.6.0
  - @benchdog-ts/authz-elements@0.6.0
  - @benchdog-ts/client@0.6.0
  - @benchdog-ts/core@0.6.0

## 0.5.0

### Minor Changes

- 2881a79: Add `ToolbarHarness` and `ToolbarFlagHarness` to `@benchdog-ts/ember/test-support`. They are
  Harnessed harnesses for `<BenchdogToolbar>`: they read the flags and their values, switch a
  boolean flag and clear the overrides. Each row of the toolbar now has an `aria-label` with the
  key of its flag.

### Patch Changes

- @benchdog-ts/client@0.5.0

## 0.4.0

### Patch Changes

- @benchdog-ts/client@0.4.0

## 0.3.0

### Patch Changes

- @benchdog-ts/client@0.3.0

## 0.2.0

### Patch Changes

- @benchdog-ts/client@0.2.0

## 0.1.0

### Minor Changes

- ef2e4d9: The first release of Benchdog for TypeScript: the core evaluator and audit chain, the admin API and dashboard, the Prisma store, the Redis cache, the Express, Hono, Fastify, Next.js, Remix and NestJS hosts, the Ember addon, the browser client, React, Vue and Svelte, and the OpenFeature providers.

### Patch Changes

- Updated dependencies [ef2e4d9]
  - @benchdog-ts/client@0.1.0
