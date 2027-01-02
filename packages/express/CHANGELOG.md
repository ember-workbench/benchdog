# @benchdog-ts/express

## 0.10.1

### Patch Changes

- Updated dependencies [488bdfa]
  - @benchdog-ts/core@0.10.1
  - @benchdog-ts/admin-api@0.10.1
  - @benchdog-ts/authz@0.10.1

## 0.10.0

### Patch Changes

- ec5e8de: A request that is no correct `Request` (a bad host, the path `//`, the method `TRACE`) gives 500 and does not stop a plain Node server. A response body that fails closes the connection and does not stop the server. Each `Set-Cookie` header of a response goes to the client. A body that `express.raw()` read reaches the handler as bytes.
- Updated dependencies [931ef0c]
- Updated dependencies [6469640]
- Updated dependencies [ddc0ec4]
  - @benchdog-ts/admin-api@0.10.0
  - @benchdog-ts/core@0.10.0
  - @benchdog-ts/authz@0.10.0

## 0.9.0

### Patch Changes

- Updated dependencies [0bf046c]
  - @benchdog-ts/authz@0.9.0
  - @benchdog-ts/admin-api@0.9.0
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
  - @benchdog-ts/admin-api@0.8.0
  - @benchdog-ts/authz@0.8.0

## 0.7.0

### Patch Changes

- @benchdog-ts/admin-api@0.7.0
  - @benchdog-ts/authz@0.7.0
  - @benchdog-ts/core@0.7.0

## 0.6.0

### Minor Changes

- d69ac89: Add the `./authz` subpath to the TS host packages: Express, Fastify and Hono middleware
  (`authz`, `can`, `requirePrincipal`, `scope`), a NestJS guard with `@Can()` and
  `@Authenticated()`, Next.js route handler and server action helpers, and Remix loader and
  action helpers. `@benchdog-ts/authz` gets `authorize` and `deniedBody`, the shared check.

### Patch Changes

- ee78ba6: The homepage and the docs links are now on https://ember-workbench.dev/.
- Updated dependencies [4a4206a]
- Updated dependencies [546db37]
- Updated dependencies [a08a1b8]
- Updated dependencies [d801123]
- Updated dependencies [d1ba5a5]
- Updated dependencies [eb34c85]
- Updated dependencies [d69ac89]
- Updated dependencies [10311c1]
- Updated dependencies [528b975]
- Updated dependencies [ee78ba6]
- Updated dependencies [08a3493]
- Updated dependencies [46ec4f2]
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
- Updated dependencies [cff4c8f]
- Updated dependencies [93c15c8]
- Updated dependencies [ffea34f]
- Updated dependencies [40f0a51]
- Updated dependencies [4039f6a]
- Updated dependencies [819359d]
  - @benchdog-ts/authz@0.6.0
  - @benchdog-ts/admin-api@0.6.0
  - @benchdog-ts/core@0.6.0

## 0.5.0

### Patch Changes

- @benchdog-ts/admin-api@0.5.0
  - @benchdog-ts/core@0.5.0

## 0.4.0

### Patch Changes

- @benchdog-ts/admin-api@0.4.0
  - @benchdog-ts/core@0.4.0

## 0.3.0

### Patch Changes

- Updated dependencies [e7a2ab9]
  - @benchdog-ts/admin-api@0.3.0
  - @benchdog-ts/core@0.3.0

## 0.2.0

### Patch Changes

- Updated dependencies [7dc0ed3]
  - @benchdog-ts/admin-api@0.2.0
  - @benchdog-ts/core@0.2.0

## 0.1.0

### Minor Changes

- ef2e4d9: The first release of Benchdog for TypeScript: the core evaluator and audit chain, the admin API and dashboard, the Prisma store, the Redis cache, the Express, Hono, Fastify, Next.js, Remix and NestJS hosts, the Ember addon, the browser client, React, Vue and Svelte, and the OpenFeature providers.

### Patch Changes

- Updated dependencies [ef2e4d9]
  - @benchdog-ts/core@0.1.0
  - @benchdog-ts/admin-api@0.1.0
