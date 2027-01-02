# @benchdog-ts/kysely

## 0.10.1

### Patch Changes

- Updated dependencies [488bdfa]
  - @benchdog-ts/core@0.10.1

## 0.10.0

### Patch Changes

- Updated dependencies [ddc0ec4]
  - @benchdog-ts/core@0.10.0

## 0.9.0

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

- 5e85ac6: Add `@benchdog-ts/kysely`: a flag store on Kysely and PostgreSQL. It passes the store contract,
  and it uses the tables of `@benchdog-ts/prisma`. It keeps no session state outside a
  transaction, so it runs through a pooler in transaction mode (Neon, Supavisor). Run
  `benchdogMigrations` on a direct connection.
- 819359d: Add guarded rollouts. `MemoryMetricStore` and `KyselyMetricStore` keep metric samples and guards.
  The admin API adds `POST /metrics`, the guard routes and `POST /cron/rollouts`. A guard halts a
  rollout or rolls it back one step. The cron route writes `rollout.completed` after 24 hours at
  100% with no halt. The dashboard adds the Health page.

### Patch Changes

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
