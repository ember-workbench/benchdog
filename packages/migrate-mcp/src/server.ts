import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'

import { ToolError } from './db.js'
import { shadowApplyTool } from './shadow.js'
import {
  compileTool,
  explainTool,
  inspectSchemaTool,
  lintTool,
  proposePlanTool,
  statisticsTool,
} from './tools.js'
import type { Config } from './tools.js'

export const TOOL_NAMES = [
  'inspect_schema',
  'statistics',
  'lint',
  'explain',
  'propose_plan',
  'compile',
  'shadow_apply',
] as const

/** What the server tells the agent at the start of a session. */
export const SERVER_INSTRUCTIONS = `Benchdog Migrate moves a field or a table to a new form while the app runs: expand, dual write, backfill, verify, cut over, contract.

Your work is to explain a migration and to propose a plan. The Benchdog compiler writes the migrations. Do not write the SQL that runs, and do not edit a file that the compiler wrote: change the plan, then compile again.

The order of the tools:
1. inspect_schema and statistics: read the schema and the planner statistics of the database of the app.
2. explain and lint: read what a statement, a migration file or a plan does.
3. propose_plan: check the plan that you wrote. Its description says how to write a plan.
4. shadow_apply: apply the plan to a throwaway database with synthetic rows.
5. compile: write the migration files into the app.

Safety rules of this server:
- No tool changes the phase of a migration. A person changes a phase in the dashboard or with the CLI.
- No tool writes to the database of the app. The server opens it as read-only, and it reads only the catalog and the planner statistics.
- No tool gives a value of a row. The context is the schema and the statistics.
- shadow_apply writes only to the shadow database, in a schema that it makes and drops. Its rows are synthetic.
- An explanation says where each field comes from: "rule" (a named rule of the explainer), "lint" or "trace" (a value that shadow_apply measured). "unknown" is a valid answer. Do not replace it with a guess: tell the person that it is not known.`

const PLAN_GUIDE = `How to write a plan (YAML, schema spec/schema/migrate/plan.schema.json):

id: normalize_email            # lower case, digits and _
spec: 1
shape: same_table              # same_table | move_field | table_rewrite
adapter: { migrator: rails, store: postgres }   # migrator: rails | django | prisma | drizzle | kysely | alembic | sql. store: postgres | mysql | sqlite
source: { table: users, columns: [email] }      # key: the unique key column, the default is id
target:
  table: users                 # same_table: the source table. move_field: a table that is there, with joinKey. table_rewrite: a new table.
  columns:
    - { name: email_normalized, type: string, limit: 320, nullable: false }
transform:
  forward: { columns: { email_normalized: "lower(trim(email))" } }   # one expression for each target column
  reverse: { columns: { email: email_normalized } }                  # one expression for each source column
sync: { mode: app }            # app | trigger
backfill: { batch: 500, runner: cli }
verify: { invariants: ["email_normalized = lower(email_normalized)"], fullDiff: true }
flag: migrate.normalize_email
owner: team-accounts

Rules:
- Column types: text, string, integer, bigint, decimal, float, boolean, date, datetime, json, uuid, binary.
- An expression uses a closed grammar: literals, columns, the operators = <> < <= > >= AND OR NOT || + - * / % LIKE, IS [NOT] NULL, [NOT] IN, CASE WHEN, CAST(x AS type) and the functions lower, upper, trim, ltrim, rtrim, length, coalesce, nullif, substr, replace, split_part, round, abs, floor, ceil, greatest, least, left, right. It has no subquery and no free SQL.
- A transform that the grammar cannot write is a hook: forward: { hook: "Module.function" }. A hook runs in app code. It cannot go with sync.mode: trigger.
- same_table: a target column must not have the name of a source column. move_field needs target.joinKey: the column of the target table that has the key of the source row.
- nullable: false sets NOT NULL in the contract step. The expand step adds each column as nullable.`

interface ToolContent {
  [key: string]: unknown
  content: { type: 'text'; text: string }[]
  isError?: boolean
}

const json = (value: unknown): string => JSON.stringify(value, null, 2)

/** Runs a tool. The result is JSON text. A problem is a result with `isError`. */
async function respond(fn: () => Promise<unknown>): Promise<ToolContent> {
  try {
    return { content: [{ type: 'text', text: json(await fn()) }] }
  } catch (error) {
    const code = error instanceof ToolError ? error.code : 'error'
    const message = error instanceof Error ? error.message : String(error)
    return {
      content: [{ type: 'text', text: json({ ok: false, error: { code, message } }) }],
      isError: true,
    }
  }
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
const WRITES_FILES = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }

function registerInspectSchema(server: McpServer, config: Config): void {
  server.registerTool(
    'inspect_schema',
    {
      title: 'Inspect the schema',
      description:
        'Reads the catalog of the database of the app (BENCHDOG_MIGRATE_DATABASE_URL): the tables, and for each table the columns (type, nullable, default), the primary key, the indexes, the foreign keys, the checks and the triggers. The session is read-only. The result has no value of a row.',
      inputSchema: {
        tables: z
          .array(z.string())
          .optional()
          .describe('Only these tables. The default is each table.'),
      },
      annotations: READ_ONLY,
    },
    args => respond(() => inspectSchemaTool(config, args)),
  )
}

function registerStatistics(server: McpServer, config: Config): void {
  server.registerTool(
    'statistics',
    {
      title: 'Table statistics',
      description:
        'Reads the planner statistics of one table of the database of the app: the row estimate, the size, and for each column the NULL fraction and the distinct estimate. The numbers are estimates. The result has no value of a row.',
      inputSchema: { table: z.string().describe('The name of the table.') },
      annotations: READ_ONLY,
    },
    args => respond(() => statisticsTool(config, args)),
  )
}

function registerLint(server: McpServer): void {
  server.registerTool(
    'lint',
    {
      title: 'Lint the migrations',
      description:
        'Runs the rules of `benchdog migrate lint` on the migration files of a Rails or a Django app: a data change does not go in the migration chain, and a removal is a post-deploy migration. It reads files only.',
      inputSchema: {
        dir: z.string().describe('The root directory of the app.'),
        base: z
          .string()
          .optional()
          .describe('A git ref. Lint only the migrations that are new after it.'),
        migrator: z
          .enum(['rails', 'django'])
          .optional()
          .describe('The default comes from the files of the app.'),
      },
      annotations: READ_ONLY,
    },
    args => respond(() => lintTool(args)),
  )
}

function registerExplain(server: McpServer, config: Config): void {
  server.registerTool(
    'explain',
    {
      title: 'Explain a migration',
      description:
        'Gives a typed record for each statement of SQL text, of a migration file or of a plan: the locks, the table rewrite, the way back, the risk for the data, the compatibility with the code of the last release (N-1) and the findings. Each field has a source: "rule", "lint" or "trace". "unknown" means that the explainer has no fact: do not guess. Give one of plan, file or sql. For a plan, the records are for the expand and the contract statements.',
      inputSchema: {
        plan: z.string().optional().describe('The text of a plan (YAML or JSON).'),
        file: z
          .string()
          .optional()
          .describe('The path of a migration file: SQL, Rails, Django, Kysely or Alembic.'),
        sql: z.string().optional().describe('SQL text: one statement or more.'),
        dialect: z
          .enum(['postgres', 'mysql', 'sqlite'])
          .optional()
          .describe('For file and sql. The default is the database of the app, or postgres.'),
        migrator: z
          .enum(['rails', 'django', 'kysely', 'alembic', 'sql', 'prisma', 'drizzle'])
          .optional()
          .describe('For file. The default comes from the text of the file.'),
      },
      annotations: READ_ONLY,
    },
    args => respond(() => explainTool(config, args)),
  )
}

function registerProposePlan(server: McpServer, config: Config): void {
  server.registerTool(
    'propose_plan',
    {
      title: 'Check a proposed plan',
      description: `Checks the plan that you wrote. It does not write a file. The steps: the JSON Schema, the plan rules and the expressions; the schema of the database of the app when BENCHDOG_MIGRATE_DATABASE_URL is set (the source table, its columns and its key are there, and the target is not there yet); then a compile. The result is the problems with their codes, or the hash of the plan and the files that compile writes.\n\n${PLAN_GUIDE}`,
      inputSchema: { plan: z.string().describe('The text of the plan (YAML or JSON).') },
      annotations: READ_ONLY,
    },
    args => respond(() => proposePlanTool(config, args)),
  )
}

function registerCompile(server: McpServer): void {
  server.registerTool(
    'compile',
    {
      title: 'Compile a plan',
      description:
        'Writes the files of a plan into the app directory, as `benchdog migrate compile` does: the expand migration, the manifest benchdog/migrate/<id>.lock.json and the cleanup checklist. It writes files only. It does not run a migration and it does not change a phase. Give plan (the text) or planFile (a path from dir). Set contract only for the cleanup PR.',
      inputSchema: {
        plan: z.string().optional().describe('The text of the plan (YAML or JSON).'),
        planFile: z.string().optional().describe('The path of the plan file, from dir.'),
        dir: z.string().describe('The root directory of the app.'),
        contract: z.boolean().optional().describe('Also write the contract migration.'),
      },
      annotations: WRITES_FILES,
    },
    args => respond(() => compileTool(args)),
  )
}

function registerShadowApply(server: McpServer, config: Config): void {
  server.registerTool(
    'shadow_apply',
    {
      title: 'Apply a plan to the shadow database',
      description:
        'Applies a plan to the throwaway database of BENCHDOG_MIGRATE_SHADOW_URL with synthetic rows. It refuses when that URL is not set or names the database of the app. The steps: make the source table (from setupSql, or from the catalog of the app), insert rows that come from the column types, apply the expand statements (up), run the backfill, run the forward diff (0 rows), run the backfill a second time (no value changes), apply down, apply up again. Each step has a time and pass or fail. The records of the expand statements have "trace" findings: the measured time, and on PostgreSQL the lock and the rewrite. The transform of a hook is not checked. PostgreSQL and SQLite only.',
      inputSchema: {
        plan: z.string().describe('The text of the plan (YAML or JSON).'),
        setupSql: z
          .string()
          .optional()
          .describe(
            'The CREATE TABLE of the source table (and of the target table of a move_field plan). The default is the definition in the catalog of the app.',
          ),
        rows: z
          .number()
          .int()
          .min(1)
          .max(1000)
          .optional()
          .describe('The number of synthetic rows. The default is 25.'),
      },
      annotations: WRITES_FILES,
    },
    args => respond(() => shadowApplyTool(config, args)),
  )
}

/**
 * The MCP server of Benchdog Migrate. It holds no API key. It reads the database of the app,
 * and it writes only to the shadow database and to the files of the app.
 */
export function createServer(config: Config): McpServer {
  const server = new McpServer(
    { name: 'benchdog-migrate', version: '0.7.0' },
    { instructions: SERVER_INSTRUCTIONS },
  )
  registerInspectSchema(server, config)
  registerStatistics(server, config)
  registerLint(server)
  registerExplain(server, config)
  registerProposePlan(server, config)
  registerCompile(server)
  registerShadowApply(server, config)
  return server
}
