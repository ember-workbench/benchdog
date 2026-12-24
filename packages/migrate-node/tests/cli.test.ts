import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { Runtime, USAGE, connect, runCli } from '../src/index.js'
import { ENGINES, NOW, cli, compile, makeRuntime, openDb, splitName } from './support.js'
import type { TestDb } from './support.js'

describe.each(ENGINES)('the command line on $engine', ({ engine, skip }) => {
  const id = 'cli_email'
  let db: TestDb
  let runtime: Runtime

  beforeEach(async context => {
    if (skip) return context.skip()
    db = await openDb(engine, 'cli')
    runtime = makeRuntime(db, compile(db, 'sql_normalize_email', { id }).manifest)
    await db.executor.query("INSERT INTO users (email) VALUES ('A@b.c'), ('d@e.f')")
  })
  afterEach(async () => {
    await db?.close()
  })

  it('shows the usage', async () => {
    expect(await cli(runtime)).toEqual([0, `${USAGE}\n`])
    expect((await cli(runtime, 'help'))[1]).toContain('benchdog-migrate <command>')
    expect(USAGE).toMatch(/tick\s+One step of the automation/)
    expect(USAGE).toMatch(/migrate pre\|post/)
  })

  it('moves a migration with the commands', async () => {
    expect(await cli(runtime, 'plan', '--actor', 'ana')).toEqual([
      0,
      'cli_email                        planned          active   read 0%\n',
    ])
    expect(await cli(runtime, 'advance', id, '--actor', 'ana')).toEqual([
      1,
      'Refused: gate_failed (closed gates: expand_applied)\n',
    ])
    expect(await cli(runtime, 'migrate', 'pre', '--migrations', db.dir)).toEqual([
      0,
      'ran 20261212070000_benchdog_cli_email_expand\nskipped (post-deploy) 20261212070001_benchdog_cli_email_contract\n'
        .replaceAll('0_benchdog', '0 benchdog')
        .replaceAll('1_benchdog', '1 benchdog'),
    ])
    expect(await cli(runtime, 'advance', id, '--actor', 'ana')).toEqual([0, 'expanded (active)\n'])
    // The tick of the command adds no writer row: the app sends the heartbeat.
    expect((await cli(runtime, 'tick'))[1]).toMatch(/^cli_email\s+expanded\s+active\s*\n$/)
    expect(await cli(runtime, 'advance', id, '--actor', 'ana')).toEqual([
      1,
      'Refused: gate_failed (closed gates: writers_ready)\n',
    ])
    await runtime.heartbeat()
    expect(await cli(runtime, 'advance', id, '--actor', 'ana')).toEqual([
      0,
      'dual_writing (active)\n',
    ])
    expect(await cli(runtime, 'pause', id, '--actor', 'ana', '--reason', 'wait')).toEqual([
      0,
      'dual_writing (paused)\n',
    ])
    expect(await cli(runtime, 'resume', id, '--automation')).toEqual([
      1,
      'Refused: person_required\n',
    ])
    expect((await cli(runtime, 'resume', id, '--actor', 'ana'))[0]).toBe(0)
    expect((await cli(runtime, 'advance', id, '--actor', 'ana'))[0]).toBe(0)
    expect(await cli(runtime, 'backfill', id, '--budget', '30')).toEqual([
      0,
      'backfill done: 2 rows\n',
    ])
    expect((await cli(runtime, 'advance', id, '--actor', 'ana'))[1]).toBe('verifying (active)\n')
    await db.executor.query(
      "INSERT INTO users (id, email, email_normalized) VALUES (50, 'x', 'BAD')",
    )
    expect(await cli(runtime, 'verify', id)).toEqual([
      0,
      'invariant invariant1: 1 mismatches in 3 rows (keys 50)\nfull_diff forward: 1 mismatches in 3 rows (keys 50)\n',
    ])
    expect(await cli(runtime, 'retreat', id, '--to', 'backfilling', '--actor', 'ana')).toEqual([
      0,
      'backfilling (active)\n',
    ])
    expect(await cli(runtime, 'fail', id, '--automation')).toEqual([0, 'backfilling (failed)\n'])
    expect((await cli(runtime, 'retry', id, '--actor', 'ana'))[0]).toBe(0)
    expect(await cli(runtime, 'ramp', id, '10', '--actor', 'ana')).toEqual([
      1,
      'Refused: not_ramping\n',
    ])
    expect(await cli(runtime, 'rollback', id, '--actor', 'ana')).toEqual([
      0,
      'rolled_back (active)\n',
    ])

    const [code, status] = await cli(runtime, 'status', id, '--references', '0')
    expect(code).toBe(0)
    expect(status).toContain('next: none')
    expect(status).toContain('closed gates: none')
    expect(status).toContain('  referenceCount: 0\n')
    expect(status).toContain('  writers: {"registered":1,"ready":1}\n')
    const json = JSON.parse((await cli(runtime, 'status', id, '--json'))[1]) as {
      migration: { phase: string }
      closedGates: string[]
    }
    expect(json.migration.phase).toBe('rolled_back')
    const [, events] = await cli(runtime, 'events', id)
    expect(events).toMatch(/Z create {2}-> planned \(active\) by person ana\n/)
    expect(events).toMatch(
      /Z fail backfilling -> backfilling \(failed\) by automation benchdog-migrate\n/,
    )
    expect(events.endsWith('The audit trail is whole.\n')).toBe(true)
  })

  it('gives the code 2 and a message for a command that is not valid', async () => {
    expect(await cli(runtime, 'explode')).toEqual([2, 'Error: Unknown command explode.\n'])
    expect(await cli(runtime, 'advance')).toEqual([2, 'Error: Give the id of a migration.\n'])
    expect((await cli(runtime, 'advance', 'none'))[1]).toMatch(
      /^Error: No manifest for the migration none/,
    )
    expect((await cli(runtime, 'advance', id))[1]).toMatch(
      /^Error: The migration cli_email is not in the ledger/,
    )
    expect(await cli(runtime, 'retreat', id)).toEqual([
      2,
      'Error: Give the phase to go back to: retreat <id> --to PHASE.\n',
    ])
    expect(await cli(runtime, 'ramp', id, 'ten')).toEqual([
      2,
      'Error: Give a percent from 0 to 100: ramp <id> <percent>.\n',
    ])
    expect(await cli(runtime, 'migrate', 'now')).toEqual([2, 'Error: The phase is pre or post.\n'])
    expect(await cli(runtime, 'verify', id, '--direction', 'up')).toEqual([
      2,
      'Error: --direction is forward or reverse.\n',
    ])
    expect((await cli(runtime, 'status', '--nope'))[0]).toBe(2)
    expect(await cli(runtime, 'status', id, '--references', 'x')).toEqual([
      2,
      'Error: --references takes a whole number.\n',
    ])
  })
})

describe('the command line with DATABASE_URL', () => {
  let dir: string
  const lines: string[] = []
  const run = (...args: string[]): Promise<number> =>
    runCli(args, {
      cwd: dir,
      env: { DATABASE_URL: `sqlite:${join(dir, 'app.db')}`, USER: 'ana', BENCHDOG_BUILD: 'b7' },
      out: line => lines.push(line),
    })

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'benchdog-cli-'))
    lines.length = 0
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('connects, reads the manifests and the config file, and runs the SQL migrations', async () => {
    const db = { engine: 'sqlite', dir } as TestDb
    // The compiler writes db/migrations and benchdog/migrate in the app.
    const plan = compile(db, 'split_customer_name', {
      edit: text => text.replace(/throttle: \[[^\]]*\]/, 'throttle: [fixed]'),
    })
    mkdirSync(join(dir, 'db/migrations'), { recursive: true })
    for (const version of [plan.expand, plan.contract]) {
      const name = `${version}_benchdog_split_customer_name_${version === plan.expand ? 'expand' : 'contract'}.sql`
      const { renameSync } = await import('node:fs')
      renameSync(join(dir, name), join(dir, 'db/migrations', name))
    }
    const { initFiles } = await import('@benchdog-ts/migrate/compiler')
    for (const file of initFiles({
      migrator: 'sql',
      store: 'sqlite',
      now: new Date(NOW.getTime() - 1000),
    })) {
      writeFileSync(join(dir, file.path), file.content)
    }
    writeFileSync(
      join(dir, 'db/migrations/1_create_customers.sql'),
      "CREATE TABLE customers (id integer PRIMARY KEY AUTOINCREMENT, name text);\n--> statement-breakpoint\nINSERT INTO customers (name) VALUES ('Ada Lovelace');\n",
    )
    writeFileSync(
      join(dir, 'benchdog/migrate/runtime.mjs'),
      "export default runtime => {\n  runtime.hook('Customers::SplitName', row => {\n    const [first, last] = String(row.name).split(' ')\n    return { first_name: first, last_name: last }\n  })\n  runtime.declareDualWrite('split_customer_name')\n}\n",
    )

    expect(await run('migrate', 'pre')).toBe(0)
    expect(lines.filter(line => line.startsWith('ran'))).toHaveLength(3)
    expect(await run('plan')).toBe(0)
    expect(await run('advance', 'split_customer_name')).toBe(0)
    expect(await run('tick')).toBe(0)
    expect(await run('advance', 'split_customer_name')).toBe(1)
    expect(lines.at(-1)).toBe('Refused: gate_failed (closed gates: writers_ready)')

    // The app is the writer: it has the hook and the dual write, and it sends the heartbeat.
    const app = await connect(`sqlite:${join(dir, 'app.db')}`)
    const writer = new Runtime({
      executor: app.executor,
      manifests: [plan.manifest],
      build: 'b7',
    })
    writer.hook('Customers::SplitName', splitName)
    writer.declareDualWrite('split_customer_name')
    await writer.heartbeat()
    await app.close()
    expect(await run('advance', 'split_customer_name')).toBe(0)
    expect(await run('advance', 'split_customer_name')).toBe(0)
    expect(await run('backfill', 'split_customer_name')).toBe(0)
    expect(lines.at(-1)).toBe('backfill done: 1 rows')

    const connection = await connect(`file:${join(dir, 'app.db')}`)
    const { rows } = await connection.executor.query('SELECT first_name, last_name FROM customers')
    expect(rows.map(row => ({ ...row }))).toEqual([{ first_name: 'Ada', last_name: 'Lovelace' }])
    const writers = await connection.executor.query('SELECT build FROM benchdog_migration_writers')
    expect(writers.rows.map(row => row.build)).toEqual(['b7'])
    await connection.close()
  })

  it('needs DATABASE_URL, a URL that it knows, and a config file that is there', async () => {
    expect(await runCli(['plan'], { env: {}, out: line => lines.push(line) })).toBe(2)
    expect(lines.at(-1)).toBe('Error: Set DATABASE_URL to the database of the app.')
    expect(
      await runCli(['plan'], { env: { DATABASE_URL: 'redis://x' }, out: line => lines.push(line) }),
    ).toBe(2)
    expect(lines.at(-1)).toMatch(/^Error: The database URL must start with/)
    expect(await run('plan')).toBe(2)
    expect(lines.at(-1)).toMatch(/^Error: The ledger tables are not in the database/)
    expect(await run('plan', '--config', 'none.mjs')).toBe(2)
    expect(lines.at(-1)).toBe('Error: No file none.mjs.')
  })
})
