# Coding agents

A coding agent can explain a migration and propose a plan. The Benchdog compiler writes the
migrations. The agent does not write the SQL that runs.

Benchdog holds no API key and calls no model. The agent that you use does the work, through two
skills and an MCP server.

## The skills

```bash
npm i -D @benchdog-ts/skills && npx benchdog-skills
```

The command writes these files into `.claude/skills/`:

| Skill                      | Use                                                       |
| -------------------------- | --------------------------------------------------------- |
| `benchdog-migrate`         | Plan, explain and operate a migration.                    |
| `benchdog-migrate-cleanup` | Remove the old side after the soak, in two pull requests. |

## The MCP server

```bash
npm install --save-dev @benchdog-ts/migrate-mcp pg
```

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

| Tool             | What it does                                                           |
| ---------------- | ---------------------------------------------------------------------- |
| `inspect_schema` | Reads the tables, columns, keys, indexes and triggers.                 |
| `statistics`     | Reads the row estimate and the NULL fraction of each column.           |
| `lint`           | Runs the rules of `benchdog migrate lint` on a Rails or a Django app.  |
| `explain`        | Gives a typed record for each statement of a migration or a plan.      |
| `propose_plan`   | Checks the plan that the agent wrote against the rules and the schema. |
| `compile`        | Writes the files of a plan, as `benchdog migrate compile` does.        |
| `shadow_apply`   | Applies a plan to a throwaway database with synthetic rows.            |

## The safety rules

- No tool changes a phase. A person does that in the dashboard or with the CLI.
- No tool writes to the database of the app. The server opens it as read-only. Give the server
  a role that can only read.
- No tool gives a value of a row. The agent gets the schema and the statistics.
- `shadow_apply` writes only to the shadow database. It refuses a shadow URL that names the
  database of the app.
- The cut over and the cleanup need the approval of a second person. An agent does not approve.

## An explanation

`explain` gives one record for each statement: the locks, the rewrite, the reversibility, the
data-loss risk and the compatibility with the build before. Each field names its source:

- `rule`: a rule of the explainer for this statement form.
- `lint`: a rule of the linter.
- `trace`: a measurement on the shadow database, for example the lock that PostgreSQL took.

A field is `unknown` when the statement does not give enough to decide. For MySQL, the locks and
the rewrite of a schema change are `unknown`: they depend on the version and the engine.

## The shadow check

`shadow_apply` runs these steps on a throwaway database: setup, fixtures, up, backfill, forward
diff, invariants, backfill again, down, up again, cleanup. It works on PostgreSQL and SQLite.
It does not run the reverse transform or the contract migration.
