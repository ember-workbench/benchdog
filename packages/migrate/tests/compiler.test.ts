import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { PLAN_SCHEMA } from '../src/compiler/plan-schema.js'
import {
  checkPlan,
  compilePlan,
  initFiles,
  parsePlanText,
  planHash,
} from '../src/compiler/index.js'
import type { Manifest } from '../src/compiler/index.js'

const NOW = new Date('2026-12-12T07:00:00Z')
const spec = fileURLToPath(new URL('../../../spec/', import.meta.url))
const compileDir = join(spec, 'vectors/migrate/compile')

const filesUnder = (dir: string, prefix = ''): string[] =>
  readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    return statSync(path).isDirectory()
      ? filesUnder(path, `${prefix}${name}/`)
      : [`${prefix}${name}`]
  })

// A plan as a loose object, for a test that breaks one field.
interface Loose {
  adapter: { migrator: string }
  transform: { forward: { columns: Record<string, string> } }
  verify: { invariants: string[]; shadowReads?: { ramp: number[] } }
}

const planText = (name: string): string => readFileSync(join(compileDir, name, 'plan.yaml'), 'utf8')

describe('the plan schema of the compiler', () => {
  it('is a copy of spec/schema/migrate/plan.schema.json', () => {
    const file = JSON.parse(readFileSync(join(spec, 'schema/migrate/plan.schema.json'), 'utf8'))
    expect(PLAN_SCHEMA).toEqual(file)
  })
})

describe('spec/vectors/migrate/compile', () => {
  const cases = readdirSync(compileDir).filter(name => name !== 'init')

  for (const name of cases) {
    it(`${name}: the compiler writes the expected files`, () => {
      const options = join(compileDir, name, 'options.json')
      const extra = existsSync(options)
        ? (JSON.parse(readFileSync(options, 'utf8')) as Record<string, string>)
        : {}
      const result = compilePlan(planText(name), { now: NOW, contract: true, ...extra })
      if (!result.ok) throw new Error(JSON.stringify(result.problems))
      const expected = filesUnder(join(compileDir, name, 'expected')).sort()
      expect(result.files.map(file => file.path).sort()).toEqual(expected)
      for (const file of result.files) {
        const want = readFileSync(join(compileDir, name, 'expected', file.path), 'utf8')
        expect(file.content, file.path).toBe(want)
      }
    })
  }

  it.each(['normalize_email', 'sql_normalize_email'])(
    '%s: the contract does not take the version of the expand',
    name => {
      // Another migration of the app has the second of this compile.
      const taken = ['20261212070000']
      const result = compilePlan(planText(name), { now: NOW, contract: true, taken })
      if (!result.ok) throw new Error('compile failed')
      const { expand, contract } = result.manifest.migrations
      expect([expand?.version, contract?.version]).toEqual(['20261212070001', '20261212070002'])
    },
  )

  it('init writes the ledger migration', () => {
    const files = initFiles({ migrator: 'rails', now: NOW })
    expect(files).toHaveLength(1)
    const want = readFileSync(join(compileDir, 'init/rails', files[0]!.path), 'utf8')
    expect(files[0]!.content).toBe(want)
  })

  it.each([
    ['sql', 'postgres'],
    ['sql_mysql', 'mysql'],
    ['sql_sqlite', 'sqlite'],
    ['prisma', 'postgres'],
    ['drizzle', 'postgres'],
    ['kysely', 'postgres'],
    ['alembic', 'postgres'],
  ] as const)('init writes the ledger migration of %s', (name, store) => {
    const migrator = (name.startsWith('sql') ? 'sql' : name) as
      'sql' | 'prisma' | 'drizzle' | 'kysely' | 'alembic'
    const files = initFiles({ migrator, store, now: NOW })
    expect(files).toHaveLength(1)
    const want = readFileSync(join(compileDir, 'init', name, files[0]!.path), 'utf8')
    expect(files[0]!.content).toBe(want)
  })

  it('init writes the ledger app of Django', () => {
    const files = initFiles({ migrator: 'django' })
    expect(files.map(file => file.path).sort()).toEqual(
      filesUnder(join(compileDir, 'init/django')).sort(),
    )
    for (const file of files) {
      expect(file.content).toBe(readFileSync(join(compileDir, 'init/django', file.path), 'utf8'))
    }
  })
})

describe('compilePlan for Django', () => {
  const text = planText('django_normalize_email')

  it('takes the app and the model from the table name', () => {
    const result = compilePlan(text, { latest: '0003_user_locale' })
    if (!result.ok) throw new Error('compile failed')
    expect(result.manifest.host).toEqual({
      app: 'accounts',
      appDir: 'accounts',
      model: 'accounts.User',
      expandAfter: '0003_user_locale',
    })
    expect(result.manifest.paramStyle).toBe('format')
    expect(result.files[0]!.path).toBe(
      'accounts/migrations/0004_benchdog_django_normalize_email_expand.py',
    )
  })

  it('takes the next number after each migration of the app', () => {
    const result = compilePlan(text, { latest: '0003_user_locale', taken: ['0009_other'] })
    if (!result.ok) throw new Error('compile failed')
    expect(result.manifest.migrations.expand?.version).toBe('0010')
  })

  it('has no dependency in an app with no migrations', () => {
    const result = compilePlan(text, { latest: null })
    if (!result.ok) throw new Error('compile failed')
    expect(result.files[0]!.content).toContain('dependencies = []')
    expect(result.manifest.migrations.expand?.version).toBe('0001')
  })

  it('keeps the expand migration, and puts the contract after the last migration', () => {
    const first = compilePlan(text, { latest: '0003_user_locale' })
    if (!first.ok) throw new Error('compile failed')
    const later = compilePlan(text, {
      latest: '0007_more',
      taken: ['0004_benchdog_django_normalize_email_expand', '0007_more'],
      previous: first.manifest,
      contract: true,
    })
    if (!later.ok) throw new Error('compile failed')
    expect(later.manifest.migrations.expand).toEqual(first.manifest.migrations.expand)
    expect(later.files[0]!.content).toContain('[("accounts", "0003_user_locale")]')
    expect(later.manifest.migrations.contract?.name).toBe(
      '0008_benchdog_django_normalize_email_contract',
    )
    expect(later.files[1]!.content).toContain('[("accounts", "0007_more")]')
    // The next compile keeps both files.
    const again = compilePlan(text, { latest: '0008_x', previous: later.manifest, contract: true })
    if (!again.ok) throw new Error('compile failed')
    expect(again.files.map(file => file.content)).toEqual(later.files.map(file => file.content))
  })

  it('writes a percent sign two times, for the format style of the driver', () => {
    const plan = parsePlanText(text) as Loose
    plan.verify.invariants = ["email_normalized <> '100%'"]
    const result = compilePlan(plan, { latest: null })
    if (!result.ok) throw new Error(JSON.stringify(result.problems))
    expect(result.manifest.statements.invariant1!.sql).toContain("'100%%'")
  })
})

describe('compilePlan', () => {
  const text = planText('split_customer_name')
  const compiled = (): { manifest: Manifest; paths: string[] } => {
    const result = compilePlan(text, { now: NOW })
    if (!result.ok) throw new Error(JSON.stringify(result.problems))
    return { manifest: result.manifest, paths: result.files.map(file => file.path) }
  }

  it('does not write the contract migration with no contract option', () => {
    const { manifest, paths } = compiled()
    expect(manifest.migrations.contract).toBeNull()
    expect(paths.some(path => path.endsWith('_contract.rb'))).toBe(false)
  })

  it('keeps the version of a migration from the last compile', () => {
    const { manifest } = compiled()
    const later = compilePlan(text, { now: new Date('2027-01-01T00:00:00Z'), previous: manifest })
    if (!later.ok) throw new Error('compile failed')
    expect(later.manifest.migrations.expand).toEqual(manifest.migrations.expand)
    expect(later.warnings).toEqual([])
  })

  it('gives a warning when the plan changed after the last compile', () => {
    const { manifest } = compiled()
    const changed = text.replace('team-billing', 'team-growth')
    const later = compilePlan(changed, { now: NOW, previous: manifest })
    if (!later.ok) throw new Error('compile failed')
    expect(later.warnings).toHaveLength(1)
    expect(later.manifest.planHash).not.toBe(manifest.planHash)
  })

  it('takes the model from the option', () => {
    const result = compilePlan(text, { now: NOW, model: 'Billing::Customer' })
    if (!result.ok) throw new Error('compile failed')
    expect(result.manifest.host.model).toBe('Billing::Customer')
  })

  it('has a statement for each direction that uses expressions, and none for a hook', () => {
    const { manifest } = compiled()
    expect(manifest.forwardHook).toBe('Customers::SplitName')
    expect(manifest.statements.syncForward).toBeUndefined()
    expect(manifest.statements.syncReverse).toBeDefined()
  })

  it('gives the problems of a plan that the schema refuses', () => {
    const result = compilePlan({ id: 'x' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.problems.every(problem => problem.code === 'schema')).toBe(true)
  })

  it('gives the codes of the plan rules and of the expressions', () => {
    const plan = parsePlanText(planText('normalize_email')) as Loose
    plan.transform.forward.columns.email_normalized = 'pg_sleep(1)'
    plan.verify.invariants = ['email_normalized =']
    plan.verify.shadowReads = { ramp: [50, 10] }
    const result = checkPlan(plan)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.problems.map(problem => problem.code)).toEqual([
        'ramp_order',
        'expr_function',
        'expr_syntax',
      ])
    }
  })

  it('refuses an expression that reads a column of the other side', () => {
    const plan = parsePlanText(planText('normalize_email')) as Loose
    plan.transform.forward.columns.email_normalized = 'lower(email_normalized)'
    const result = compilePlan(plan, { now: NOW })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.problems[0]!.code).toBe('expr_column')
  })

  it('refuses a migrator and a shape that it does not write yet', () => {
    const plan = parsePlanText(planText('normalize_email')) as Loose
    plan.adapter.migrator = 'salesforce'
    const result = compilePlan(plan, { now: NOW })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.problems[0]!.code).toBe('unsupported')
  })

  it('gives the same hash for the same plan with another key order', () => {
    const plan = parsePlanText(text) as Record<string, unknown>
    const reversed = Object.fromEntries(Object.entries(plan).reverse())
    expect(planHash(reversed as never)).toBe(planHash(plan as never))
    expect(planHash(plan as never)).toMatch(/^[0-9a-f]{64}$/)
  })
})
