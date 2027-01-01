import { describe, expect, it } from 'vitest'

import {
  cleanupChecklist,
  compilePlan,
  djangoField,
  djangoModelOf,
  initFiles,
  railsModelName,
} from '../src/compiler/index.js'
import type { CompileOptions, Manifest, SqlMigrator } from '../src/compiler/index.js'
import type { MigratorName, Plan, Shape, StoreName } from '../src/types.js'
import { EACH_TYPE, expressions, plan } from './characterization/plans.js'

// These tests pin the full text that the compiler writes, as it is. The SQL runs on the databases
// of customers, so a space that is different is a failure. The files of
// spec/vectors/migrate/compile pin the usual plans. This file pins the other branches.

const NOW = new Date('2026-12-12T07:00:00Z')

function compile(
  input: Plan,
  options: CompileOptions = {},
): { manifest: Manifest; migrations: string; warnings: string[] } {
  const result = compilePlan(input, { now: NOW, contract: true, ...options })
  if (!result.ok) throw new Error(JSON.stringify(result.problems))
  // The last two files are the manifest and the checklist.
  const migrations = result.files.slice(0, -2).map(file => `=== ${file.path}\n${file.content}`)
  return {
    manifest: result.manifest,
    migrations: `\n${migrations.join('\n')}`,
    warnings: result.warnings,
  }
}

const problems = (input: Plan): unknown => {
  const result = compilePlan(input, { now: NOW, contract: true })
  return result.ok ? 'ok' : result.problems
}

/** Each statement of a manifest on one line, with its parameters. */
const statements = (manifest: Manifest): string =>
  `\n${Object.entries(manifest.statements)
    .map(([name, { sql, binds }]) => `${name} (${binds.join(', ')}): ${sql}`)
    .join('\n')}\n`

describe('the migrations of a plan with each type of column', () => {
  it.each<[Shape, MigratorName, StoreName]>([
    ['same_table', 'sql', 'postgres'],
    ['same_table', 'sql', 'mysql'],
    ['same_table', 'sql', 'sqlite'],
    ['same_table', 'rails', 'postgres'],
    ['same_table', 'rails', 'mysql'],
    ['same_table', 'django', 'postgres'],
    ['same_table', 'django', 'mysql'],
    ['table_rewrite', 'rails', 'mysql'],
    ['table_rewrite', 'sql', 'mysql'],
    ['table_rewrite', 'kysely', 'postgres'],
    ['table_rewrite', 'alembic', 'sqlite'],
    ['move_field', 'sql', 'sqlite'],
    ['cross_store', 'sql', 'mysql'],
    ['cross_store', 'kysely', 'sqlite'],
  ])('%s, %s, %s', (shape, migrator, store) => {
    expect(compile(plan(shape, migrator, store)).migrations).toMatchSnapshot()
  })

  it.each<[MigratorName, StoreName]>([
    ['rails', 'mysql'],
    ['django', 'mysql'],
    ['alembic', 'postgres'],
    ['kysely', 'sqlite'],
    ['prisma', 'postgres'],
  ])('with sync triggers, %s, %s', (migrator, store) => {
    const input = plan('same_table', migrator, store, {
      ...expressions('same_table', 'entry_key'),
      sync: { triggerNet: true },
    })
    expect(compile(input).migrations).toMatchSnapshot()
  })
})

describe('the statements of a plan', () => {
  const DIALECTS = ['postgres', 'mysql', 'sqlite'] as const
  const SHAPES = ['same_table', 'move_field', 'table_rewrite', 'cross_store'] as const

  for (const shape of SHAPES) {
    it.each(DIALECTS)(`${shape}, %s: a hook in each direction`, store => {
      expect(statements(compile(plan(shape, 'sql', store)).manifest)).toMatchSnapshot()
    })
  }

  for (const shape of SHAPES.slice(0, 3)) {
    it.each(DIALECTS)(`${shape}, %s: expressions and a key with a name`, store => {
      const input = plan(shape, 'sql', store, expressions(shape, 'entry_key'))
      expect(statements(compile(input).manifest)).toMatchSnapshot()
    })
    it(`${shape}: the percent signs of a driver with the format style`, () => {
      const input = plan(shape, 'alembic', 'mysql', expressions(shape))
      expect(statements(compile(input).manifest)).toMatchSnapshot()
    })
    it(`${shape}: an expression in one direction`, () => {
      const change = expressions(shape)
      const { forward, reverse } = change.transform!
      const hook = { hook: 'Entries::Hook' }
      const names = (transform: Plan['transform']): string[] =>
        Object.keys(
          compile(plan(shape, 'sql', 'sqlite', { ...change, transform })).manifest.statements,
        )
      expect({
        forward: names({ forward, reverse: hook }),
        reverse: names({ forward: hook, reverse }),
      }).toMatchSnapshot()
    })
  }

  it('takes the key of the target table from the plan', () => {
    for (const shape of ['table_rewrite', 'cross_store'] as const) {
      const input = plan(shape, 'sql', 'postgres')
      input.target.key = 'box_id'
      const { manifest, migrations } = compile(input)
      expect(statements(manifest)).toMatchSnapshot()
      expect(migrations).toContain('"box_id"')
    }
  })
})

describe('the manifest', () => {
  const head = ({ statements: _statements, ...rest }: Manifest): string =>
    JSON.stringify(rest, null, 2)

  it('has the defaults of a plan with no options', () => {
    expect(head(compile(plan('same_table', 'rails', 'sqlite')).manifest)).toMatchSnapshot()
  })

  it('has each option of a plan', () => {
    const input = plan('table_rewrite', 'rails', 'postgres', {
      ...expressions('table_rewrite'),
      sync: { mode: 'app', bulkGuard: 'lint', triggerNet: false },
      backfill: {
        batch: 200,
        minBatch: 50,
        maxBatch: 400,
        targetBatchMs: 10,
        sleepMs: 20,
        backoffMs: 30,
        runner: 'sidekiq',
        throttle: ['replication_lag', 'lock_waits'],
        limits: { replicationLagMs: 1, lockWaits: 2, load: 0.5, apiRemaining: 0.1 },
      },
      verify: {
        invariants: ['new_a IS NOT NULL'],
        fullDiff: true,
        shadowReads: { ramp: [1, 50, 100], minSamples: 7 },
        mismatchBudget: { offline: 3, shadowRate: 0.01 },
        soakHours: 48,
        compare: { trim: true },
      },
      deadline: '2027-02-01',
    })
    expect(head(compile(input).manifest)).toMatchSnapshot()
  })

  it('has the mapping of a cross-store plan, and null for a hook', () => {
    const change = expressions('cross_store')
    const forward = { columns: { new_a: 'old_a', new_b: 'old_b' } }
    const transform = { forward, reverse: { hook: 'Entries::Reverse' } }
    const input = plan('cross_store', 'sql', 'mysql', { ...change, transform, verify: {} })
    expect(head(compile(input).manifest)).toMatchSnapshot()
  })
})

describe('a compile after another compile', () => {
  it.each<[MigratorName, StoreName]>([
    ['rails', 'postgres'],
    ['django', 'postgres'],
    ['alembic', 'postgres'],
    ['sql', 'postgres'],
  ])('%s: keeps the versions and the host settings', (migrator, store) => {
    const input = plan('same_table', migrator, store, expressions('same_table'))
    const refs = ({ manifest, migrations }: ReturnType<typeof compile>): unknown => ({
      migrations: manifest.migrations,
      host: manifest.host,
      parents: migrations.match(/^.*(?:down_revision|dependencies) = .*$/gm),
    })
    const first = compile(input, {
      contract: false,
      latest: '0003_a',
      model: 'shop.Entry',
      app: 'shop',
      appDir: 'src/shop',
      dir: 'db/other',
      railsVersion: '8.0',
      taken: ['20261212070000', '0005_b'],
    })
    const later = { now: new Date('2027-01-01T00:00:00Z') }
    const second = compile(input, { ...later, previous: first.manifest, latest: '0007_c' })
    const third = compile(input, { ...later, previous: second.manifest, latest: null })
    const other = compile(input, { ...later, previous: { ...first.manifest, id: 'other' } })
    const none = compile(input, { ...later, latest: null })
    expect([first, second, third, other, none].map(refs)).toMatchSnapshot()
    const changed = compile({ ...input, owner: 'team-b' }, { previous: first.manifest })
    expect(changed.warnings).toMatchSnapshot()
  })

  it('takes the model of the target table from the option, then from the last compile', () => {
    const input = plan('table_rewrite', 'rails', 'postgres')
    const first = compile(input, { targetModel: 'Shop::Box' }).manifest
    expect(first.host).toEqual({ model: 'OrderEntry', targetModel: 'Shop::Box' })
    expect(compile(input, { previous: first }).manifest.host).toEqual(first.host)
    expect(compile(input).manifest.host.targetModel).toBe('Box')
  })
})

describe('the problems of a plan', () => {
  const same = (change: Partial<Plan>): Plan =>
    plan('same_table', 'sql', 'postgres', { ...expressions('same_table'), ...change })
  const two = (change: Partial<Plan>): Plan =>
    plan('table_rewrite', 'sql', 'postgres', { ...expressions('table_rewrite'), ...change })

  it.each<[string, Plan]>([
    ['the schema', { ...same({}), spec: 2 } as unknown as Plan],
    ['a migrator with no compiler', plan('same_table', 'salesforce', 'postgres')],
    ['a store with no dialect', plan('same_table', 'sql', 'salesforce')],
    ['two tables with Django', plan('move_field', 'django', 'postgres')],
    ['two tables with sync triggers', two({ sync: { mode: 'trigger' } })],
    ['two stores with Rails', plan('cross_store', 'rails', 'postgres')],
    [
      'two stores that the compiler does not write',
      plan('cross_store', 'sql', 'postgres', {
        source: { store: 'mysql', table: 'session', columns: ['old_a'] },
      }),
    ],
    [
      'two stores with an invariant',
      plan('cross_store', 'sql', 'postgres', { verify: { invariants: ['a_text IS NULL'] } }),
    ],
    [
      'two stores with an expression',
      plan('cross_store', 'sql', 'mysql', {
        ...expressions('cross_store'),
        verify: {},
      }),
    ],
    [
      'the key as a column of a side',
      two({ source: { table: 'order_entries', key: 'old_a', columns: ['old_a', 'old_b'] } }),
    ],
    [
      'a hook with a trigger, and a batch that is not in its bounds',
      same({
        transform: plan('same_table', 'sql', 'postgres').transform,
        sync: { mode: 'trigger' },
        backfill: { batch: 10, minBatch: 20, throttle: ['api_allocation'] },
      }),
    ],
    [
      'the columns and the tables do not agree',
      same({
        source: { table: 'other', columns: ['new_a', 'old_b'] },
        target: {
          table: 'order_entries',
          columns: [
            { name: 'new_a', type: 'text' },
            { name: 'new_a', type: 'text' },
          ],
        },
      }),
    ],
    [
      'a move with no join key',
      {
        ...plan('move_field', 'sql', 'postgres'),
        target: { table: 'order_entries', columns: EACH_TYPE },
      },
    ],
    [
      'one table with two stores',
      same({ source: { store: 'redis', table: 'order_entries', columns: ['old_a', 'old_b'] } }),
    ],
    ['a ramp that does not end at 100', same({ verify: { shadowReads: { ramp: [10, 50] } } })],
    [
      'an expression that is not in the grammar',
      same({
        transform: {
          forward: { columns: { new_a: 'pg_sleep(1)', new_b: "'no end" } },
          reverse: { columns: { old_a: 'new_a +', old_b: 'old_b' } },
        },
        verify: { invariants: ['new_a =', 'CAST(new_a AS money)'] },
      }),
    ],
    [
      'an expression that the store cannot run',
      plan('same_table', 'sql', 'mysql', {
        ...expressions('same_table'),
        verify: { invariants: ["split_part(new_a, 'x', 1) = ''"] },
      }),
    ],
  ])('%s', (_name, input) => {
    expect(problems(input)).toMatchSnapshot()
  })
})

describe('the other files and names', () => {
  it('writes the ledger with the options of the app', () => {
    const text = (
      migrator: 'rails' | SqlMigrator,
      store: 'postgres' | 'mysql' | 'sqlite',
    ): string =>
      initFiles({
        migrator,
        store,
        now: NOW,
        dir: 'db/other',
        latest: 'abc',
        railsVersion: '8.0',
        taken: ['20261212070000'],
      })
        .map(file => `\n=== ${file.path}\n${file.content}`)
        .join('')
    expect(text('rails', 'postgres').slice(0, 400)).toMatchSnapshot()
    expect(text('alembic', 'mysql')).toMatchSnapshot()
    expect(text('kysely', 'sqlite')).toMatchSnapshot()
  })

  it('writes the checklist of each migrator', () => {
    const list = (shape: Shape, migrator: MigratorName): string =>
      cleanupChecklist(compile(plan(shape, migrator, 'postgres')).manifest)
    expect(list('same_table', 'rails')).toMatchSnapshot()
    expect(list('table_rewrite', 'rails')).toMatchSnapshot()
    expect(list('same_table', 'django')).toMatchSnapshot()
    expect(list('table_rewrite', 'alembic')).toMatchSnapshot()
    expect(list('move_field', 'sql')).toMatchSnapshot()
  })

  it('gives the model of a table', () => {
    const tables = [
      'customers',
      'order_entries',
      'boxes',
      'bus_passes',
      'glass',
      'news',
      'a',
      '_x_',
    ]
    expect(
      tables.map(table => [table, railsModelName(table), djangoModelOf(table)]),
    ).toMatchSnapshot()
  })

  it('gives the Django field of each type of column', () => {
    expect(
      EACH_TYPE.map(column => [djangoField(column, true), djangoField(column, false)]),
    ).toMatchSnapshot()
  })
})
