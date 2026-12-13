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

/**
 * The command line of the runtime: `benchdog-migrate <command> [id]`. It gives the exit code:
 * 0, 1 for an action that the phase machine refused, 2 for an error.
 */
export async function runCli(argv: readonly string[], options: CliOptions = {}): Promise<number> {
  const out = options.out ?? ((line: string) => void process.stdout.write(`${line}\n`))
  const env = options.env ?? process.env
  const cwd = options.cwd ?? process.cwd()
  let close: (() => Promise<void>) | undefined
  try {
    const { values, positionals } = parseArgs({
      args: [...argv],
      options: OPTIONS,
      allowPositionals: true,
    })
    const [command, id, extra] = positionals
    if (command === undefined || command === 'help' || values.help) {
      out(USAGE)
      return 0
    }

    let runtime = options.runtime
    if (!runtime) {
      const url = env.DATABASE_URL
      if (!url) throw new MigrateError('Set DATABASE_URL to the database of the app.')
      const connection = await connect(url)
      close = connection.close
      runtime = new Runtime({
        executor: connection.executor,
        manifestDir: resolve(cwd, values.dir ?? 'benchdog/migrate'),
        ...(env.BENCHDOG_SERVICE ? { service: env.BENCHDOG_SERVICE } : {}),
        ...(env.BENCHDOG_BUILD ? { build: env.BENCHDOG_BUILD } : {}),
      })
      const files = values.config
        ? [values.config]
        : ['runtime.js', 'runtime.mjs'].map(name => resolve(runtime!.config.manifestDir, name))
      const config = files.map(file => resolve(cwd, file)).find(file => existsSync(file))
      if (values.config && !config) throw new MigrateError(`No file ${values.config}.`)
      if (config) {
        const module = (await import(pathToFileURL(config).href)) as {
          default?: (runtime: Runtime) => unknown
        }
        if (typeof module.default !== 'function') {
          throw new MigrateError(`The default export of ${config} must be a function.`)
        }
        await module.default(runtime)
      }
    }
    if (runtime.manifests.size === 0) runtime.loadManifests()
    if (
      !runtime.config.redis &&
      env.REDIS_URL &&
      [...runtime.manifests.values()].some(crossStore)
    ) {
      const connection = await connectRedis(env.REDIS_URL)
      const closeDb = close
      close = async () => {
        await connection.close()
        await closeDb?.()
      }
      runtime.config.redis = connection.redis
    }
    const live = runtime
    if (command !== 'migrate' && !(await live.ledger.installed())) {
      throw new MigrateError(
        'The ledger tables are not in the database. Run the migration of `benchdog migrate init`.',
      )
    }

    const attest: MigrationAttest = {}
    const references = whole(values.references, 'references')
    if (references !== undefined) attest.referenceCount = references
    if (values['flag-archived']) attest.flagArchived = true
    if (values['scaffolding-removed']) attest.scaffoldingRemoved = true
    if (values['cleanup-deployed']) live.config.cleanupDeployed = () => true
    const direction = values.direction ?? 'forward'
    if (direction !== 'forward' && direction !== 'reverse') {
      throw new MigrateError('--direction is forward or reverse.')
    }
    const reason = values.reason ?? null
    const actor: Actor = values.automation
      ? AUTOMATION
      : { kind: 'person', id: values.actor ?? env.BENCHDOG_ACTOR ?? env.USER ?? 'unknown' }

    const control = (): Control => {
      if (id === undefined) throw new MigrateError('Give the id of a migration.')
      return live.control(id)
    }
    const show = (row: Pick<MigrationRow, 'id' | 'phase' | 'status' | 'read_percent'>): void =>
      out(
        `${row.id.padEnd(32)} ${row.phase.padEnd(16)} ${row.status.padEnd(8)} read ${row.read_percent}%`,
      )
    const moved = (result: Moved): void => out(`${result.phase} (${result.status})`)

    switch (command) {
      case 'plan':
        for (const manifest of live.manifests.values()) {
          show(await live.control(manifest.id).register(actor))
        }
        break
      case 'status': {
        if (id === undefined) {
          for (const row of await live.ledger.all()) show(row)
          break
        }
        const row = await control().row()
        const facts = await control().facts(row, attest)
        const to = nextPhase(row.phase)
        const policy = control().manifest.policy
        const closed = to
          ? GATES[to as Exclude<ForwardPhase, 'planned'>].filter(
              gate => !gateOpen(gate, facts, policy),
            )
          : []
        if (values.json) {
          out(JSON.stringify({ migration: row, facts, next: to, closedGates: closed }, null, 2))
          break
        }
        show(row)
        out(`next: ${to ?? 'none'}`)
        out(`closed gates: ${closed.length === 0 ? 'none' : closed.join(', ')}`)
        for (const [name, value] of Object.entries(facts)) {
          out(`  ${name}: ${JSON.stringify(value)}`)
        }
        break
      }
      case 'advance':
        moved(await control().advance({ actor, approval: values['approved-by'], attest, reason }))
        break
      case 'retreat':
        if (!values.to) {
          throw new MigrateError('Give the phase to go back to: retreat <id> --to PHASE.')
        }
        moved(await control().retreat({ to: values.to as Phase, actor, reason }))
        break
      case 'rollback':
        moved(await control().rollback({ actor, reason }))
        break
      case 'pause':
      case 'resume':
      case 'retry':
      case 'fail':
        moved(await control().change(command, { actor, reason }))
        break
      case 'ramp': {
        if (extra === undefined || !/^\d+$/.test(extra)) {
          throw new MigrateError('Give a percent from 0 to 100: ramp <id> <percent>.')
        }
        out(`${id}: read percent ${await control().ramp(Number(extra), { actor, reason })}`)
        break
      }
      case 'backfill': {
        const budget = whole(values.budget, 'budget')
        const outcome = await control()
          .row()
          .then(() =>
            live.backfillRunner(id!).run(budget === undefined ? {} : { budgetSeconds: budget }),
          )
        const job = await live.ledger.job(id!, 'backfill')
        out(`backfill ${outcome}: ${job ? job.rows_done : 0} rows`)
        break
      }
      case 'verify': {
        control()
        for (const check of await live.verifier(id!).run(direction as Direction)) {
          const keys = check.sampleKeys.length === 0 ? '' : ` (keys ${check.sampleKeys.join(', ')})`
          out(
            `${check.kind} ${check.name ?? check.direction}: ${check.mismatches} mismatches ` +
              `in ${check.rowsCompared} rows${keys}`,
          )
        }
        break
      }
      case 'events': {
        control()
        for (const event of await live.ledger.events(id!)) {
          out(
            `${ledgerTime(event.at).toISOString()} ${event.action} ${event.from_phase ?? ''} -> ${event.to_phase} ` +
              `(${event.to_status}) by ${event.actor_kind} ${event.actor_id}` +
              (event.approved_by ? `, approved by ${event.approved_by}` : ''),
          )
        }
        out(
          (await live.ledger.eventsValid(id!))
            ? 'The audit trail is whole.'
            : 'The audit trail does NOT match its hashes.',
        )
        break
      }
      case 'tick':
        // The command is not a writer of the app tables: it adds no writer row.
        for (const result of await live.tick({ writer: false })) {
          out(
            `${result.id.padEnd(32)} ${result.phase.padEnd(16)} ${result.status.padEnd(8)}` +
              (result.advanced ? ' advanced' : ''),
          )
        }
        break
      case 'relay':
        control()
        out(`${id}: ${await live.relayOutbox(id!)} outbox rows sent`)
        break
      case 'purge-source':
        control()
        out(`${id}: ${await live.purgeSource(id!)} keys removed`)
        break
      case 'migrate': {
        if (id !== 'pre' && id !== 'post') throw new MigrateError('The phase is pre or post.')
        const dir = resolve(cwd, values.migrations ?? 'db/migrations')
        await runSqlMigrations(live.db.executor, dir, { phase: id, log: out })
        break
      }
      default:
        throw new MigrateError(`Unknown command ${command}.`)
    }
    return 0
  } catch (error) {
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
  } finally {
    await close?.()
  }
}
