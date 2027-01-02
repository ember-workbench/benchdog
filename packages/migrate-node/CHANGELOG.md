# @benchdog-ts/migrate-node

## 0.10.1

### Patch Changes

- Updated dependencies [bb3bb4d]
  - @benchdog-ts/migrate@0.10.1

## 0.10.0

### Patch Changes

- Updated dependencies [9566e0b]
  - @benchdog-ts/migrate@0.10.0

## 0.9.0

### Minor Changes

- 546b5c1: The Node runtime of Benchdog Migrate runs three more shapes. A `move_field` plan and a
  `table_rewrite` plan use `dualWrite` for a write to each table, and `dualDelete` sends a delete
  to the other table and keeps a tombstone. The full diff counts the target rows that have no
  source row. A `cross_store` plan moves Redis hashes to a SQL table: give `ioredisStore(client)`
  or `nodeRedisStore(client)` to the runtime. The backfill scans the prefix, the full diff compares
  each row with its hash, and after the cut over an outbox and `relayOutbox` send each write to
  Redis. `benchdog-migrate purge-source <id>` removes the Redis keys after the contract.
- 0a8aba8: Add `@benchdog-ts/migrate-node`, the Node runtime of Benchdog Migrate. It has the ledger, the
  phase control, the backfill runner (also as a BullMQ processor), the verifier, the read path
  with shadow reads, the admin API, a runner for plain SQL migrations with deploy phases, and the
  `benchdog-migrate` command. It runs on PostgreSQL, MySQL and SQLite, through `pg`, `mysql2`,
  better-sqlite3, `node:sqlite`, Kysely, Prisma or Drizzle.

### Patch Changes

- Updated dependencies [6521364]
- Updated dependencies [ed17310]
- Updated dependencies [baa7e4a]
- Updated dependencies [ea213c3]
- Updated dependencies [8237a36]
- Updated dependencies [2170644]
- Updated dependencies [5f30af2]
- Updated dependencies [a15c129]
  - @benchdog-ts/migrate@0.9.0
