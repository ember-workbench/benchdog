---
'@benchdog-ts/migrate-node': minor
---

Add `@benchdog-ts/migrate-node`, the Node runtime of Benchdog Migrate. It has the ledger, the
phase control, the backfill runner (also as a BullMQ processor), the verifier, the read path
with shadow reads, the admin API, a runner for plain SQL migrations with deploy phases, and the
`benchdog-migrate` command. It runs on PostgreSQL, MySQL and SQLite, through `pg`, `mysql2`,
better-sqlite3, `node:sqlite`, Kysely, Prisma or Drizzle.
