# @benchdog-ts/svelte

## 0.10.1

### Patch Changes

- @benchdog-ts/authz@0.10.1
  - @benchdog-ts/client@0.10.1

## 0.10.0

### Patch Changes

- @benchdog-ts/authz@0.10.0
  - @benchdog-ts/client@0.10.0

## 0.9.0

### Patch Changes

- Updated dependencies [0bf046c]
  - @benchdog-ts/authz@0.9.0
  - @benchdog-ts/client@0.9.0

## 0.8.0

### Patch Changes

- @benchdog-ts/authz@0.8.0
  - @benchdog-ts/client@0.8.0

## 0.7.0

### Patch Changes

- @benchdog-ts/authz@0.7.0
  - @benchdog-ts/client@0.7.0

## 0.6.0

### Minor Changes

- eb34c85: Add the `./authz` subpath to the front-end packages: React (`AuthzProvider`, `useCan`, `<Can>`),
  Vue (`createAuthzPlugin`, `useCan`, `<Can>`), Svelte (`can` and `principal` stores) and Ember
  (the `authz` service, the `can` helper, `<Can>` and `requireCan`). `@benchdog-ts/authz` gets
  `decisionsFor` (on the server) and `AuthzClient` (in the browser).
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
- Updated dependencies [d1ba5a5]
- Updated dependencies [eb34c85]
- Updated dependencies [d69ac89]
- Updated dependencies [10311c1]
- Updated dependencies [528b975]
- Updated dependencies [ee78ba6]
- Updated dependencies [6f6f262]
- Updated dependencies [a4200c8]
  - @benchdog-ts/authz@0.6.0
  - @benchdog-ts/client@0.6.0

## 0.5.0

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
