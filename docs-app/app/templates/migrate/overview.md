# Migrate

Benchdog Migrate changes a field that has live data, with no downtime and with a way back. It
works beside the migrator of your app. It does not replace it.

A change of this type has many steps: add the new field, write to the two fields, copy the old
rows, compare, move the reads, then remove the old field. Benchdog Migrate holds the state of
these steps, and it stops a step that is not safe.

## The parts

| Part         | What it does                                                                       |
| ------------ | ---------------------------------------------------------------------------------- |
| The plan     | A YAML file. It names the old side, the new side and the transform between them.   |
| The compiler | `benchdog migrate compile` writes the native migrations and the manifest.          |
| The runtime  | A library in your app. It does the dual write, the backfill, the checks and reads. |
| The ledger   | Tables in your database. They hold the phase, the jobs, the checks and the audit.  |
| The control  | The CLI of the runtime and the Migrations page of the dashboard.                   |

## The phases

| Phase            | The app writes | The app reads    | Step to enter it                               |
| ---------------- | -------------- | ---------------- | ---------------------------------------------- |
| `planned`        | old            | old              | Register the plan.                             |
| `expanded`       | old            | old              | The expand migration ran.                      |
| `dual_writing`   | old and new    | old              | Each writer has the dual write code.           |
| `backfilling`    | old and new    | old              | Start the backfill.                            |
| `backfilled`     | old and new    | old              | Automation: the backfill is complete.          |
| `verifying`      | old and new    | old              | A person confirms the end of the backfill.     |
| `reads_ramping`  | old and new    | a percent on new | The checks show no mismatch.                   |
| `cut_over`       | old and new    | new              | Reads are at 100%. A second person approves.   |
| `soaking`        | old and new    | new              | Automation: the reverse check runs.            |
| `cleanup_merged` | new            | new              | The cleanup is live. A second person approves. |
| `contracted`     | new            | new              | The contract migration ran.                    |
| `closed`         | new            | new              | The flag and the scaffolding are gone.         |

Until `cleanup_merged`, the old side stays correct. You can move the reads back, or roll back
the migration, with no data loss.

## The migrators and the databases

| Migrator                     | Runtime                        |
| ---------------------------- | ------------------------------ |
| Rails                        | The `benchdog-migrate` gem     |
| Django                       | `benchdog-migrate[django]`     |
| Alembic with SQLAlchemy      | `benchdog-migrate[sqlalchemy]` |
| Prisma, Drizzle, Kysely, SQL | `@benchdog-ts/migrate-node`    |

The databases are PostgreSQL, MySQL and SQLite. The throttle signals of the database
(replication lag, lock waits, load) are for PostgreSQL.

## The rules that Migrate enforces

- A migration in the chain does not change data. The backfill does that, in batches.
- The expand migration only adds. It runs before the deploy.
- The contract migration removes. It runs after the deploy, and it starts with the ledger guard:
  it fails when the phase is not `cleanup_merged`.
- A person, not automation, starts the steps that have risk. The cut over and the cleanup need a
  second person.
- Each phase change is an event in the ledger, with a hash chain.
