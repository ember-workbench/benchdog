import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

import { GATES, gateOpen, nextPhase } from '@benchdog-ts/migrate'
import type { Actor, ForwardPhase, MigrationAttest, Phase } from '@benchdog-ts/migrate'

import { connect } from './connect.js'
import { connectRedis } from './redis.js'
import { AUTOMATION } from './control.js'
import type { Control, Moved } from './control.js'
import { MigrateError, Refused } from './errors.js'
import { ledgerTime } from './ledger.js'
import type { MigrationRow } from './ledger.js'
import { crossStore } from './manifest.js'
import type { Direction } from './manifest.js'
import { Runtime } from './runtime.js'
import { runSqlMigrations } from './sql-migrations.js'

export const USAGE = `Usage: benchdog-migrate <command> [id] [options]

  plan                 Add each compiled plan to the ledger.
  status [id]          Show the phase of each migration, or the facts of one.
  advance <id>         Go to the next phase. The gates must be open.
  retreat <id> --to P  Go back to the phase P.
  rollback <id>        Stop the migration. The app uses only the old side.
  pause|resume|retry|fail <id>
  ramp <id> <percent>  Set the percent of the reads that use the new side.
  backfill <id>        Run the backfill in this process.
  verify <id>          Run the invariants and the full diff.
  events <id>          Show the audit trail.
  tick                 One step of the automation: the read guard and the automatic edges.
  relay <id>           Send the outbox rows of a cross-store plan to Redis.
  purge-source <id>    Remove the Redis keys of a cross-store plan. The phase must be
                       contracted or closed.
  migrate pre|post     Run the pending SQL migrations of a deploy phase.

Options:
      --actor ID             Who does the action. The default is $BENCHDOG_ACTOR or $USER.
      --automation           The actor is automation, not a person.
      --approved-by ID       The second person, for cut_over and cleanup_merged.
      --reason TEXT
      --to PHASE
      --direction DIRECTION  forward or reverse.
      --references N         The count of the code references to the old side.
      --flag-archived
      --scaffolding-removed
      --cleanup-deployed     The live code does not read the old columns.
      --budget SECONDS
      --json
      --dir DIR              The directory of the manifests. The default is benchdog/migrate.
      --migrations DIR       The directory of the SQL migrations. The default is db/migrations.
      --config FILE          A module whose default export gets the runtime: add the hooks there.
                             The default is benchdog/migrate/runtime.js or runtime.mjs.

The database is $DATABASE_URL. The Redis of a cross-store plan is $REDIS_URL, or
runtime.config.redis in the config module.
`

export interface CliOptions {
  /** Gets each line of the output. The default writes to stdout. */
  out?: (line: string) => void
  /** A runtime that is ready. With none, the command connects to `env.DATABASE_URL`. */
  runtime?: Runtime
  env?: Record<string, string | undefined>
  /** The directory that relative paths start from. The default is the working directory. */
  cwd?: string
}

const OPTIONS = {
  actor: { type: 'string' },
  automation: { type: 'boolean' },
  'approved-by': { type: 'string' },
  reason: { type: 'string' },
  to: { type: 'string' },
  direction: { type: 'string' },
  references: { type: 'string' },
  'flag-archived': { type: 'boolean' },
  'scaffolding-removed': { type: 'boolean' },
  'cleanup-deployed': { type: 'boolean' },
  budget: { type: 'string' },
  json: { type: 'boolean' },
  dir: { type: 'string' },
  migrations: { type: 'string' },
  config: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const

const whole = (text: string | undefined, name: string): number | undefined => {
  if (text === undefined) return undefined
  if (!/^\d+$/.test(text)) throw new MigrateError(`--${name} takes a whole number.`)
  return Number(text)
}

const parse = (argv: readonly string[]) =>
  parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true })

type Values = ReturnType<typeof parse>['values']

/** The Redis and database connections of a run, and the way to close them. */
interface Closer {
  close?: () => Promise<void>
}

/** What a command needs: the runtime, the parsed words and the output. */
interface Context {
  live: Runtime
  out: (line: string) => void
  id: string | undefined
  extra: string | undefined
  values: Values
  attest: MigrationAttest
  actor: Actor
  reason: string | null
  direction: Direction
  cwd: string
}

type Command = (context: Context) => Promise<void>

/** The control of the migration that the command names. */
const controlOf = (context: Context): Control => {
  if (context.id === undefined) throw new MigrateError('Give the id of a migration.')
  return context.live.control(context.id)
}

const show = (
  context: Context,
  row: Pick<MigrationRow, 'id' | 'phase' | 'status' | 'read_percent'>,
): void =>
  context.out(
    `${row.id.padEnd(32)} ${row.phase.padEnd(16)} ${row.status.padEnd(8)} read ${row.read_percent}%`,
  )

const moved = (context: Context, result: Moved): void =>
  context.out(`${result.phase} (${result.status})`)

/** Loads the module of `--config`, or the default one, and gives it the runtime. */
async function loadConfig(runtime: Runtime, values: Values, cwd: string): Promise<void> {
  const files = values.config
    ? [values.config]
    : ['runtime.js', 'runtime.mjs'].map(name => resolve(runtime.config.manifestDir, name))
  const config = files.map(file => resolve(cwd, file)).find(file => existsSync(file))
  if (values.config && !config) throw new MigrateError(`No file ${values.config}.`)
  if (!config) return
  const module = (await import(pathToFileURL(config).href)) as {
    default?: (runtime: Runtime) => unknown
  }
  if (typeof module.default !== 'function') {
    throw new MigrateError(`The default export of ${config} must be a function.`)
  }
  await module.default(runtime)
}

/** Connects to `DATABASE_URL` and makes the runtime of the app. */
async function openRuntime(
  values: Values,
  env: Record<string, string | undefined>,
  cwd: string,
  state: Closer,
): Promise<Runtime> {
  const url = env.DATABASE_URL
  if (!url) throw new MigrateError('Set DATABASE_URL to the database of the app.')
  const connection = await connect(url)
  state.close = connection.close
  const runtime = new Runtime({
    executor: connection.executor,
    manifestDir: resolve(cwd, values.dir ?? 'benchdog/migrate'),
    ...(env.BENCHDOG_SERVICE ? { service: env.BENCHDOG_SERVICE } : {}),
    ...(env.BENCHDOG_BUILD ? { build: env.BENCHDOG_BUILD } : {}),
  })
  await loadConfig(runtime, values, cwd)
  return runtime
}

/** Connects to Redis when a cross-store plan needs it and the config has none. */
async function attachRedis(
  runtime: Runtime,
  env: Record<string, string | undefined>,
  state: Closer,
): Promise<void> {
  if (runtime.config.redis || !env.REDIS_URL) return
  if (![...runtime.manifests.values()].some(crossStore)) return
  const connection = await connectRedis(env.REDIS_URL)
  const closeDb = state.close
  state.close = async () => {
    await connection.close()
    await closeDb?.()
  }
  runtime.config.redis = connection.redis
}

/** Reads the attestations of the options. */
function attestOf(values: Values, live: Runtime): MigrationAttest {
  const attest: MigrationAttest = {}
  const references = whole(values.references, 'references')
  if (references !== undefined) attest.referenceCount = references
  if (values['flag-archived']) attest.flagArchived = true
  if (values['scaffolding-removed']) attest.scaffoldingRemoved = true
  if (values['cleanup-deployed']) live.config.cleanupDeployed = () => true
  return attest
}

function directionOf(values: Values): Direction {
  const direction = values.direction ?? 'forward'
  if (direction !== 'forward' && direction !== 'reverse') {
    throw new MigrateError('--direction is forward or reverse.')
  }
  return direction
}

function actorOf(values: Values, env: Record<string, string | undefined>): Actor {
  if (values.automation) return AUTOMATION
  return { kind: 'person', id: values.actor ?? env.BENCHDOG_ACTOR ?? env.USER ?? 'unknown' }
}

async function plan(context: Context): Promise<void> {
  for (const manifest of context.live.manifests.values()) {
    show(context, await context.live.control(manifest.id).register(context.actor))
  }
}

async function status(context: Context): Promise<void> {
  const { live, out, values, attest } = context
  if (context.id === undefined) {
    for (const row of await live.ledger.all()) show(context, row)
    return
  }
  const row = await controlOf(context).row()
  const facts = await controlOf(context).facts(row, attest)
  const to = nextPhase(row.phase)
  const policy = controlOf(context).manifest.policy
  const closed = to
    ? GATES[to as Exclude<ForwardPhase, 'planned'>].filter(gate => !gateOpen(gate, facts, policy))
    : []
  if (values.json) {
    out(JSON.stringify({ migration: row, facts, next: to, closedGates: closed }, null, 2))
    return
  }
  show(context, row)
  out(`next: ${to ?? 'none'}`)
  out(`closed gates: ${closed.length === 0 ? 'none' : closed.join(', ')}`)
  for (const [name, value] of Object.entries(facts)) {
    out(`  ${name}: ${JSON.stringify(value)}`)
  }
}

async function advance(context: Context): Promise<void> {
  const { actor, attest, reason, values } = context
  moved(
    context,
    await controlOf(context).advance({ actor, approval: values['approved-by'], attest, reason }),
  )
}

async function retreat(context: Context): Promise<void> {
  const { actor, reason, values } = context
  if (!values.to) {
    throw new MigrateError('Give the phase to go back to: retreat <id> --to PHASE.')
  }
  moved(context, await controlOf(context).retreat({ to: values.to as Phase, actor, reason }))
}

async function rollback(context: Context): Promise<void> {
  const { actor, reason } = context
  moved(context, await controlOf(context).rollback({ actor, reason }))
}

/** `pause`, `resume`, `retry` and `fail` change the status with the same call. */
const change =
  (action: 'pause' | 'resume' | 'retry' | 'fail'): Command =>
  async context => {
    const { actor, reason } = context
    moved(context, await controlOf(context).change(action, { actor, reason }))
  }

async function ramp(context: Context): Promise<void> {
  const { actor, extra, reason } = context
  if (extra === undefined || !/^\d+$/.test(extra)) {
    throw new MigrateError('Give a percent from 0 to 100: ramp <id> <percent>.')
  }
  const percent = await controlOf(context).ramp(Number(extra), { actor, reason })
  context.out(`${context.id}: read percent ${percent}`)
}

async function backfill(context: Context): Promise<void> {
  const { live, values } = context
  const budget = whole(values.budget, 'budget')
  const id = context.id!
  const outcome = await controlOf(context)
    .row()
    .then(() => live.backfillRunner(id).run(budget === undefined ? {} : { budgetSeconds: budget }))
  const job = await live.ledger.job(id, 'backfill')
  context.out(`backfill ${outcome}: ${job ? job.rows_done : 0} rows`)
}

async function verify(context: Context): Promise<void> {
  controlOf(context)
  for (const check of await context.live.verifier(context.id!).run(context.direction)) {
    const keys = check.sampleKeys.length === 0 ? '' : ` (keys ${check.sampleKeys.join(', ')})`
    context.out(
      `${check.kind} ${check.name ?? check.direction}: ${check.mismatches} mismatches ` +
        `in ${check.rowsCompared} rows${keys}`,
    )
  }
}

async function events(context: Context): Promise<void> {
  const { live, out } = context
  controlOf(context)
  for (const event of await live.ledger.events(context.id!)) {
    out(
      `${ledgerTime(event.at).toISOString()} ${event.action} ${event.from_phase ?? ''} -> ${event.to_phase} ` +
        `(${event.to_status}) by ${event.actor_kind} ${event.actor_id}` +
        (event.approved_by ? `, approved by ${event.approved_by}` : ''),
    )
  }
  out(
    (await live.ledger.eventsValid(context.id!))
      ? 'The audit trail is whole.'
      : 'The audit trail does NOT match its hashes.',
  )
}

async function tick(context: Context): Promise<void> {
  // The command is not a writer of the app tables: it adds no writer row.
  for (const result of await context.live.tick({ writer: false })) {
    context.out(
      `${result.id.padEnd(32)} ${result.phase.padEnd(16)} ${result.status.padEnd(8)}` +
        (result.advanced ? ' advanced' : ''),
    )
  }
}

async function relay(context: Context): Promise<void> {
  controlOf(context)
  context.out(`${context.id}: ${await context.live.relayOutbox(context.id!)} outbox rows sent`)
}

async function purgeSource(context: Context): Promise<void> {
  controlOf(context)
  context.out(`${context.id}: ${await context.live.purgeSource(context.id!)} keys removed`)
}

async function migrate(context: Context): Promise<void> {
  const { id } = context
  if (id !== 'pre' && id !== 'post') throw new MigrateError('The phase is pre or post.')
  const dir = resolve(context.cwd, context.values.migrations ?? 'db/migrations')
  await runSqlMigrations(context.live.db.executor, dir, { phase: id, log: context.out })
}

const COMMANDS: Record<string, Command> = {
  plan,
  status,
  advance,
  retreat,
  rollback,
  pause: change('pause'),
  resume: change('resume'),
  retry: change('retry'),
  fail: change('fail'),
  ramp,
  backfill,
  verify,
  events,
  tick,
  relay,
  'purge-source': purgeSource,
  migrate,
}

/** What a run knows before it has a runtime. */
interface Setup {
  options: CliOptions
  values: Values
  positionals: string[]
  env: Record<string, string | undefined>
  cwd: string
  out: (line: string) => void
  state: Closer
}

/** Gives the runtime of the run: the one of the options, or a new one from the environment. */
async function prepareRuntime(setup: Setup): Promise<Runtime> {
  const { options, values, env, cwd, state } = setup
  const runtime = options.runtime ?? (await openRuntime(values, env, cwd, state))
  if (runtime.manifests.size === 0) runtime.loadManifests()
  await attachRedis(runtime, env, state)
  return runtime
}

/** Reads the words of the command line and makes the context of the command. */
function contextOf(setup: Setup, live: Runtime): Context {
  const { values, positionals, env, cwd, out } = setup
  const [, id, extra] = positionals
  const attest = attestOf(values, live)
  const direction = directionOf(values)
  const reason = values.reason ?? null
  const actor = actorOf(values, env)
  return { live, out, id, extra, values, attest, actor, reason, direction, cwd }
}

/** Runs the command that the words name. It gives the exit code 0. */
async function execute(setup: Setup): Promise<number> {
  const { values, positionals, out } = setup
  const command = positionals[0]
  if (command === undefined || command === 'help' || values.help) {
    out(USAGE)
    return 0
  }
  const live = await prepareRuntime(setup)
  if (command !== 'migrate' && !(await live.ledger.installed())) {
    throw new MigrateError(
      'The ledger tables are not in the database. Run the migration of `benchdog migrate init`.',
    )
  }
  const context = contextOf(setup, live)
  const run = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined
  if (!run) throw new MigrateError(`Unknown command ${command}.`)
  await run(context)
  return 0
}

/** Writes the message of an error that the command line knows, and gives its exit code. */
function exitCodeOf(error: unknown, out: (line: string) => void): number {
  if (error instanceof Refused) {
    const gates = error.missing.length > 0 ? ` (closed gates: ${error.missing.join(', ')})` : ''
    out(`Refused: ${error.code}${gates}`)
    return 1
  }
  if (error instanceof MigrateError || (error instanceof TypeError && 'code' in error)) {
    out(`Error: ${error.message}`)
    return 2
  }
  throw error
}

/**
 * The command line of the runtime: `benchdog-migrate <command> [id]`. It gives the exit code:
 * 0, 1 for an action that the phase machine refused, 2 for an error.
 */
export async function runCli(argv: readonly string[], options: CliOptions = {}): Promise<number> {
  const out = options.out ?? ((line: string) => void process.stdout.write(`${line}\n`))
  const state: Closer = {}
  try {
    const { values, positionals } = parse(argv)
    const env = options.env ?? process.env
    const cwd = options.cwd ?? process.cwd()
    return await execute({ options, values, positionals, env, cwd, out, state })
  } catch (error) {
    return exitCodeOf(error, out)
  } finally {
    await state.close?.()
  }
}
