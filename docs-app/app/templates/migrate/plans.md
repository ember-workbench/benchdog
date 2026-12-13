# Plans

A plan is a YAML file in your repo, for example `benchdog/migrate/normalize_email.plan.yaml`.

```yaml
id: normalize_email
spec: 1
shape: same_table
adapter: { migrator: rails, store: postgres }
source: { table: users, columns: [email] }
target:
  table: users
  columns:
    - { name: email_normalized, type: string, nullable: false, limit: 320 }
transform:
  forward: { columns: { email_normalized: 'lower(trim(email))' } }
  reverse: { columns: { email: email_normalized } }
sync: { mode: app }
backfill: { batch: 1000, runner: sidekiq }
verify:
  invariants: ['email_normalized = lower(email_normalized)']
  fullDiff: true
  shadowReads: { ramp: [1, 10, 50, 100] }
flag: migrate.normalize_email
owner: team-identity
```

## Commands

```bash
npx benchdog migrate init --dir .            # one time: the ledger tables
npx benchdog migrate check plan.yaml         # the schema, the rules and the expressions
npx benchdog migrate compile plan.yaml --dir .
npx benchdog migrate lint --dir .
```

`compile` writes the expand migration, the manifest `benchdog/migrate/<id>.lock.json` and the
cleanup checklist `benchdog/migrate/<id>.cleanup.md`. Commit them. Do not edit them. To change a
migration, change the plan and compile again.

`compile --contract` also writes the contract migration. Use it only for the cleanup.

## Shapes

| Shape           | What changes                                                                         |
| --------------- | ------------------------------------------------------------------------------------ |
| `same_table`    | New columns in the same table.                                                       |
| `move_field`    | Columns go to a table that is there. `target.joinKey` has the key of the source row. |
| `table_rewrite` | A new table with the key of the old table. The contract step drops the old table.    |

`move_field` and `table_rewrite` are for Rails and the SQL migrators. They use `sync.mode: app`.

## Transforms

A transform is one expression for each column, or a hook: code in your app.

```yaml
transform:
  forward: { hook: Customers::SplitName }
  reverse: { columns: { name: "trim(coalesce(first_name, '') || ' ' || coalesce(last_name, ''))" } }
```

An expression uses a closed grammar: columns, literals, operators, `CASE`, `CAST` and a fixed
list of functions. The compiler writes it as SQL for your database. The database runs it, so
the backfill does not load rows into the app.

A hook gets a row as a hash and returns the values of the other side. Use a hook when the
grammar cannot state the transform.

Give the two directions. The reverse direction keeps the old side correct after the cut over.

## Sync

| Setting                 | The dual write                                                       |
| ----------------------- | -------------------------------------------------------------------- |
| `sync.mode: app`        | The runtime does it in the transaction of each write of the app.     |
| `sync.mode: trigger`    | Database triggers do it. Also for a write that does not use the app. |
| `sync.triggerNet: true` | The app does it, and triggers are a safety net.                      |
| `sync.bulkGuard: patch` | The runtime also covers the bulk writes of the ORM (the default).    |

Triggers do not work with a hook.

## Verify

- `invariants`: expressions that must be true for each row.
- `fullDiff`: compares each row with its transform.
- `shadowReads.ramp`: the percents of the reads that go to the new side.
- `compare`: rules for values that are equal for your app, for example `trim` and
  `emptyIsNull`.

## Lint

`benchdog migrate lint` checks the migration chain of the app:

| Code                     | Meaning                                                         |
| ------------------------ | --------------------------------------------------------------- |
| `data_in_chain`          | A migration changes data.                                       |
| `mixed_ddl_data`         | One migration changes the schema and the data.                  |
| `destructive_pre_deploy` | A removal or a rename is not a post-deploy migration.           |
| `linter_missing`         | strong_migrations or django-migration-linter is not in the app. |

The comment `benchdog:phase post` makes a migration post-deploy. The comment
`benchdog:allow <code>` permits a finding.
