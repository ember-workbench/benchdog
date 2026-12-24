---
name: benchdog-migrate
description: Plan, explain and operate a stateful data migration with Benchdog Migrate (new field, dual write, backfill, verify, cut over, cleanup) in a Rails, Django, Node or SQLAlchemy app. Use when you add or change a column that has live data, move a field to a different table, rewrite a table, explain what a migration does to a database, or move a migration to its next phase.
---

# Benchdog Migrate

Benchdog Migrate changes a field that has live data, with no downtime. It works beside the
migrator of the app: Rails, Django, Prisma, Drizzle, Kysely, Alembic or plain SQL files.

A change goes through these phases, in order:

`planned` → `expanded` → `dual_writing` → `backfilling` → `backfilled` → `verifying` →
`reads_ramping` → `cut_over` → `soaking` → `cleanup_merged` → `contracted` → `closed`

Each step has gates. The ledger tables in the app database hold the phase and the audit trail.

## Your role and its limits

- You write the **plan**. The compiler writes the migrations and the SQL. Do not write the SQL
  of a migration by hand, and do not edit a file that the compiler wrote.
- You read the schema and the statistics. Do not read rows of the database of the app. Do not
  put row data in a plan, a commit or a message.
- You do not change a phase of a migration in production. A person does that in the dashboard
  or with the CLI. You can show the command.
- The cut over and the cleanup need the approval of a second person. Do not approve.

## The MCP tools

The server `benchdog-migrate-mcp` (package `@benchdog-ts/migrate-mcp`) gives these tools. Use
them when the client has them. If it does not, use the CLI commands of the next section.

| Tool             | Use                                                                             |
| ---------------- | ------------------------------------------------------------------------------- |
| `inspect_schema` | The tables, columns, keys, indexes and triggers. No rows.                       |
| `statistics`     | The row estimate and the null fraction of each column. No values.               |
| `propose_plan`   | Checks the plan that you wrote against the rules and the live schema.           |
| `explain`        | What each statement locks, rewrites and removes, and where a fact comes from.   |
| `lint`           | The rules of the migration chain of the app.                                    |
| `compile`        | Writes the migrations, the manifest and the cleanup checklist.                  |
| `shadow_apply`   | Runs up, the backfill two times, the diff, down and up on a throwaway database. |

No tool changes a phase. No tool writes to the database of the app.

## Write a plan

Put the plan in `benchdog/migrate/<id>.plan.yaml`.

```yaml
id: normalize_email
spec: 1
shape: same_table # same_table | move_field | table_rewrite
adapter: { migrator: rails, store: postgres }
source: { table: users, columns: [email] }
target:
  table: users
  columns:
    - { name: email_normalized, type: string, nullable: false, limit: 320 }
transform:
  forward: { columns: { email_normalized: 'lower(trim(email))' } }
  reverse: { columns: { email: email_normalized } }
sync: { mode: app } # app | trigger
backfill: { batch: 1000, runner: sidekiq }
verify:
  invariants: ['email_normalized = lower(email_normalized)']
  fullDiff: true
  shadowReads: { ramp: [1, 10, 50, 100] }
flag: migrate.normalize_email
owner: team-identity
```

Rules:

1. `migrator` is `rails`, `django`, `prisma`, `drizzle`, `kysely`, `alembic` or `sql`. `store` is
   `postgres`, `mysql` or `sqlite`.
2. A transform is one expression for each column, or `{ hook: Name }` for code of the app. An
   expression uses a small grammar: column names, literals, `||`, the arithmetic and comparison
   operators, `CASE`, `CAST`, and the functions `lower`, `upper`, `trim`, `ltrim`, `rtrim`,
   `length`, `coalesce`, `nullif`, `substr`, `replace`, `round`, `abs`, `floor`, `ceil`,
   `greatest`, `least`, `left` and `right`. The compiler refuses a name that it does not know.
3. Give the two directions. The reverse direction keeps the old side correct after the cut
   over, so a rollback loses no data.
4. Each target column is nullable until the contract step. `nullable: false` sets NOT NULL then.
5. `move_field` needs `target.joinKey`: the column of the target table with the key of the
   source row. `table_rewrite` makes the target table with the key of the source table.
6. `sync.mode: trigger` keeps the two sides equal with database triggers. Use it when writes do
   not all go through the models of the app. It is not available with a hook or with two tables.

Then do these steps:

1. Read the schema (`inspect_schema`) and the size of the table (`statistics`).
2. Write the plan. Check it with `propose_plan`, or with `npx benchdog migrate check <plan>`.
3. Run `shadow_apply` when a throwaway database is available. Show the result.
4. Compile: `npx benchdog migrate compile <plan> --dir <app>`.
5. Run `npx benchdog migrate lint --dir <app>`. Fix each error.
6. Show the explanation of the expand migration to the person (`explain`).
7. Open a pull request with the plan, the manifest (`benchdog/migrate/<id>.lock.json`), the
   expand migration and the code of step "Code in the app".

## Code in the app

Rails (`benchdog-migrate` gem). The dual write is automatic for the model of the manifest.

```ruby
value = Benchdog::Migrate.read("normalize_email", key: user.id,
                               old: -> { user.email.strip.downcase },
                               new: -> { user.email_normalized })
```

Django (`benchdog-migrate[django]`, app `benchdog_migrate.django`).

```python
from benchdog_migrate.django import read

value = read("normalize_email", key=user.pk,
             old=lambda: user.email.strip().lower(), new=lambda: user.email_normalized)
```

Node (`@benchdog-ts/migrate-node`). Use `sync.mode: trigger`, or call `dualWrite` after each
write to the table, in the same transaction.

Use `read` at each place that reads the field. It returns the old side or the new side for the
phase and the percent of the ramp, and it compares the two sides in the shadow phase.

## Operate

| Step               | Rails                                              | Django                                                  |
| ------------------ | -------------------------------------------------- | ------------------------------------------------------- |
| Register the plans | `bundle exec benchdog-migrate plan`                | `python manage.py benchdog_migrate plan`                |
| Status             | `bundle exec benchdog-migrate status <id>`         | `python manage.py benchdog_migrate status <id>`         |
| Next phase         | `bundle exec benchdog-migrate advance <id>`        | `python manage.py benchdog_migrate advance <id>`        |
| Backfill           | `bundle exec benchdog-migrate backfill <id>`       | `python manage.py benchdog_migrate backfill <id>`       |
| Checks             | `bundle exec benchdog-migrate verify <id>`         | `python manage.py benchdog_migrate verify <id>`         |
| Reads              | `bundle exec benchdog-migrate ramp <id> <percent>` | `python manage.py benchdog_migrate ramp <id> <percent>` |
| Go back            | `bundle exec benchdog-migrate rollback <id>`       | `python manage.py benchdog_migrate rollback <id>`       |

Node: `npx benchdog-migrate <command>`. The dashboard has the same actions on its Migrations
page, with the gates of the next phase and the audit trail.

When an advance is refused, the answer names the gates that are not open. Fix the cause. Do not
go around a gate.

## Deploy order

- The expand migration is a pre-deploy migration. It only adds.
- The contract migration is a post-deploy migration. It starts with the ledger guard: it fails
  when the phase is not `cleanup_merged`.
- A migration in the chain does not change data. The backfill does that, in batches, outside
  the chain.

For the cleanup after the soak, use the skill `benchdog-migrate-cleanup`.
