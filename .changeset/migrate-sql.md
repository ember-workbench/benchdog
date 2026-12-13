---
'@benchdog-ts/migrate': minor
'@benchdog-ts/cli': minor
---

The Migrate compiler writes migrations for the migrators `sql`, `prisma`, `drizzle`, `kysely`
and `alembic`. The contract migration starts with a SQL form of the ledger guard. `benchdog
migrate init` writes the ledger tables as SQL for PostgreSQL, MySQL or SQLite. New options:
`--store`, `--migrations-dir` and `--head`.
