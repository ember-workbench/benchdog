# @benchdog-ts/migrate-mcp

The MCP server of Benchdog Migrate, for the coding agent that you use. Benchdog Migrate moves a
field or a table to a new form while the app runs: expand, dual write, backfill, verify, cut
over, contract.

The agent explains a migration and proposes a plan. The Benchdog compiler writes the
migrations. The agent does not write the SQL that runs.

The server holds no API key. It does not call a model.

## Tools

| Tool             | What it does                                                                                  |
| ---------------- | --------------------------------------------------------------------------------------------- |
| `inspect_schema` | Reads the tables, columns, keys, indexes, foreign keys, checks and triggers from the catalog. |
| `statistics`     | Reads the row estimate, the size, and the NULL fraction and distinct estimate of each column. |
| `lint`           | Runs the rules of `benchdog migrate lint` on the migrations of a Rails or a Django app.       |
| `explain`        | Gives a typed record for each statement of SQL text, of a migration file or of a plan.        |
| `propose_plan`   | Checks the plan that the agent wrote. Its description tells the agent how to write a plan.    |
| `compile`        | Writes the files of a plan into the app, as `benchdog migrate compile` does.                  |
| `shadow_apply`   | Applies a plan to a throwaway database with synthetic rows: up, backfill two times, down, up. |

## Install

Add the package and the driver of your database to the app:

```bash
npm install --save-dev @benchdog-ts/migrate-mcp pg   # or mysql2. SQLite needs no driver.
```

The server needs Node 22.13 or later.

### Claude Code

```bash
claude mcp add benchdog-migrate \
  --env BENCHDOG_MIGRATE_DATABASE_URL=postgresql://readonly@localhost:5432/app \
  --env BENCHDOG_MIGRATE_SHADOW_URL=postgresql://dev@localhost:5432/app_shadow \
  -- npx benchdog-migrate-mcp
```

### An MCP client with a JSON config

For example `.mcp.json` in the root of the project:

```json
{
  "mcpServers": {
    "benchdog-migrate": {
      "command": "npx",
      "args": ["benchdog-migrate-mcp"],
      "env": {
        "BENCHDOG_MIGRATE_DATABASE_URL": "postgresql://readonly@localhost:5432/app",
        "BENCHDOG_MIGRATE_SHADOW_URL": "postgresql://dev@localhost:5432/app_shadow"
      }
    }
  }
}
```

The server uses stdio. It writes the protocol to stdout and each other message to stderr.

## Environment

| Variable                        | Use                                                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `BENCHDOG_MIGRATE_DATABASE_URL` | The database of the app. `inspect_schema`, `statistics` and the schema check of `propose_plan` read it. |
| `BENCHDOG_MIGRATE_SHADOW_URL`   | A throwaway database. Only `shadow_apply` uses it.                                                      |

A URL starts with `postgres://`, `postgresql://`, `mysql://`, `sqlite:` or `file:`. The two
variables are optional. A tool that needs a URL that is not set gives an error with a code.

On PostgreSQL, the server reads the schemas of the search path of the session. To read a
different schema, add `?options=-c%20search_path%3Dmy_schema` to the URL.

## Safety rules

- **No tool changes a phase.** A person changes the phase of a migration in the dashboard or
  with the CLI.
- **No tool writes to the database of the app.** The server opens it as read-only:
  `SET default_transaction_read_only = on` on PostgreSQL, a read-only file on SQLite and
  `SET SESSION TRANSACTION READ ONLY` on MySQL. It runs only catalog and statistics queries.
  Give the server a role that can only read. Then the database also refuses a write.
- **No tool gives a value of a row.** The context of the agent is the schema and the
  statistics. `statistics` does not read `most_common_vals`, `histogram_bounds` or a table of
  the app. A default or a CHECK in the catalog can have a literal: that is schema, not a row.
- **`shadow_apply` writes only to the shadow database.** It refuses to start when
  `BENCHDOG_MIGRATE_SHADOW_URL` is not set, or when it names the database of the app (the same
  host, port and database name, with any user or option). On PostgreSQL it makes a schema
  `bdm_shadow_<random>`, sets the search path to it, and drops it at the end. On SQLite it uses
  a database in memory: it does not open the file of the URL.
- **The rows of the shadow database are synthetic.** The server makes each value from the type
  of the column. It copies the definition of a table from the catalog of the app. It does not
  copy a row.
- **`setupSql` runs on the shadow database as it is.** Use a shadow database that has nothing
  that you need.
- **`compile` and `lint` use the files of the directory that the agent gives.** `compile`
  writes the migration files, the manifest and the cleanup checklist. It does not run a
  migration.

## Explanations

`explain` gives one record for each statement:

```json
{
  "statement": "ALTER TABLE \"users\" ALTER COLUMN \"email_normalized\" SET NOT NULL",
  "kind": "set_not_null",
  "table": "users",
  "locks": {
    "level": "ACCESS EXCLUSIVE",
    "blocksReads": true,
    "blocksWrites": true,
    "source": "rule",
    "rule": "pg_alter_table_access_exclusive",
    "why": "…"
  },
  "rewrite": { "value": false, "source": "rule", "rule": "catalog_only", "why": "…" },
  "reversible": { "value": true, "source": "rule", "rule": "set_not_null_reversible", "why": "…" },
  "dataLoss": { "risk": "none", "source": "rule", "rule": "schema_only", "why": "…" },
  "nMinusOne": {
    "compatible": "unknown",
    "source": "rule",
    "rule": "constraint_on_old_writes",
    "why": "…"
  },
  "findings": [
    {
      "code": "not_null_scan_skipped",
      "severity": "info",
      "source": "rule",
      "rule": "not_null_scan_skipped",
      "message": "…"
    }
  ]
}
```

Each field says where its value comes from:

- `rule`: a named rule of the explainer in `@benchdog-ts/migrate`.
- `lint`: a rule of `benchdog migrate lint`.
- `trace`: a value that `shadow_apply` measured: the time of a statement, and on PostgreSQL
  the lock from `pg_locks` and the rewrite from the file of the table.

`unknown` is a valid answer. The explainer does not guess. For example, it does not know if
`ALTER COLUMN ... TYPE` writes the table again, because the statement does not have the old
type. For MySQL, the locks and the rewrite of a schema change are `unknown`: they depend on the
version and the `ALGORITHM`.

The explainer reads SQL. In a Rails, Django, Kysely or Alembic file it reads the SQL in the
file and the DSL calls that the Benchdog compiler writes. Each other call is a record with the
kind `unknown`.

## `shadow_apply`

The steps, each with a time and `pass`, `fail`, `not_checked` or `skipped`:

1. `setup`: makes the source table from `setupSql`, or from the catalog of the app (the
   columns and the primary key).
2. `fixtures`: inserts synthetic rows (25, or `rows`).
3. `up`: applies the expand statements, and measures each statement.
4. `backfill`: runs the backfill statement over all rows.
5. `forward_diff`: counts the rows that differ from the forward transform. The count must be 0.
6. `invariants`: runs each invariant of the plan.
7. `backfill_again`: runs the backfill a second time. No value can change: the backfill is
   idempotent.
8. `down`: applies the down statements of the expand step.
9. `up_again`: applies the expand statements a second time.
10. `cleanup`: drops the schema.

The tool compiles the plan for the `sql` migrator, so each statement is plain SQL. It does not
check the transform of a hook (a hook runs only in app code), the reverse transform or the
contract migration. The result lists these in `notChecked`. It runs on PostgreSQL and SQLite.

## Licence

MIT.
