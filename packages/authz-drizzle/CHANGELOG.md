# @benchdog-ts/authz-drizzle

## 0.10.1

### Patch Changes

- @benchdog-ts/authz@0.10.1

## 0.10.0

### Patch Changes

- @benchdog-ts/authz@0.10.0

## 0.9.0

### Patch Changes

- Updated dependencies [0bf046c]
  - @benchdog-ts/authz@0.9.0

## 0.8.0

### Patch Changes

- @benchdog-ts/authz@0.8.0

## 0.7.0

### Patch Changes

- @benchdog-ts/authz@0.7.0

## 0.6.0

### Minor Changes

- d1ba5a5: Add query filters for `authz.scope()`: `planToPrismaWhere` and `planToDrizzleWhere`, on the
  null-safe `buildFilter` of the core.
- 528b975: Add the authz stores: `AuthzStore` (grants, dashboard roles and the authz audit chain of SPEC
  11.10) with `MemoryGrantStore`, `PrismaAuthzStore` (`@benchdog-ts/authz-prisma`) and the
  Drizzle stores for PostgreSQL, MySQL and SQLite (`@benchdog-ts/authz-drizzle`).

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
  - @benchdog-ts/authz@0.6.0
