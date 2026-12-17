import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { migrateCompile, migrateInit, migrateLint } from '../src/index.js'

const NOW = new Date('2026-12-12T07:00:00Z')
const plan = fileURLToPath(
  new URL('../../../spec/vectors/migrate/compile/split_customer_name/plan.yaml', import.meta.url),
)

const app = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'benchdog-migrate-'))
  writeFileSync(join(dir, 'Gemfile.lock'), 'GEM\n  specs:\n    railties (8.0.2)\n')
  return dir
}

describe('benchdog migrate init', () => {
  it('writes the ledger migration with the Rails version of the app', async () => {
    const dir = app()
    const result = await migrateInit({ dir, migrator: 'rails', now: NOW })
    expect(result).toEqual({
      code: 0,
      output: 'wrote db/migrate/20261212070000_create_benchdog_migrate_ledger.rb\n',
    })
    const file = readFileSync(
      join(dir, 'db/migrate/20261212070000_create_benchdog_migrate_ledger.rb'),
      'utf8',
    )
    expect(file).toContain('ActiveRecord::Migration[8.0]')
    expect(file).toContain('create_table :benchdog_migrations, id: :string')
  })

  it('does not write a second ledger migration', async () => {
    const dir = app()
    await migrateInit({ dir, migrator: 'rails', now: NOW })
    const again = await migrateInit({ dir, migrator: 'rails', now: new Date('2027-01-01') })
    expect(again.output).toContain('The ledger migration is there')
    expect(readdirSync(join(dir, 'db/migrate'))).toHaveLength(1)
  })

  it('refuses a migrator that is not available', async () => {
    expect((await migrateInit({ dir: app(), migrator: 'flyway' })).code).toBe(1)
  })
})

describe('benchdog migrate compile', () => {
  it('writes the expand migration, the manifest and the checklist', async () => {
    const dir = app()
    const result = await migrateCompile({ dir, plan, now: NOW })
    expect(result.code).toBe(0)
    expect(result.output).toContain(
      'wrote db/migrate/20261212070000_benchdog_split_customer_name_expand.rb',
    )
    expect(result.output).toContain('wrote benchdog/migrate/split_customer_name.lock.json')
    expect(result.output).toContain('wrote benchdog/migrate/split_customer_name.cleanup.md')
    expect(readdirSync(join(dir, 'db/migrate'))).toEqual([
      '20261212070000_benchdog_split_customer_name_expand.rb',
    ])
  })

  it('keeps the expand migration and adds the contract migration on a later compile', async () => {
    const dir = app()
    await migrateCompile({ dir, plan, now: NOW })
    const later = new Date('2027-01-20T10:00:00Z')
    const result = await migrateCompile({ dir, plan, now: later, contract: true })
    expect(result.code).toBe(0)
    expect(readdirSync(join(dir, 'db/migrate')).sort()).toEqual([
      '20261212070000_benchdog_split_customer_name_expand.rb',
      '20270120100001_benchdog_split_customer_name_contract.rb',
    ])
  })

  it('takes the next free version when the app has the version of the time', async () => {
    const dir = app()
    await migrateInit({ dir, migrator: 'rails', now: NOW })
    await migrateCompile({ dir, plan, now: NOW })
    expect(readdirSync(join(dir, 'db/migrate')).sort()).toEqual([
      '20261212070000_create_benchdog_migrate_ledger.rb',
      '20261212070001_benchdog_split_customer_name_expand.rb',
    ])
  })

  it('checks a plan and writes no file', async () => {
    const dir = app()
    const result = await migrateCompile({ dir, plan, check: true })
    expect(result.output).toMatch(/^The plan split_customer_name is valid\. Hash: [0-9a-f]{64}\n$/)
    expect(readdirSync(dir)).toEqual(['Gemfile.lock'])
  })

  it('prints the problems of a plan and writes no file', async () => {
    const dir = app()
    mkdirSync(join(dir, 'plans'))
    const bad = join(dir, 'plans/bad.yaml')
    writeFileSync(bad, readFileSync(plan, 'utf8').replace('ramp: [1, 10, 50, 100]', 'ramp: [9, 3]'))
    const result = await migrateCompile({ dir, plan: bad, now: NOW })
    expect(result.code).toBe(1)
    expect(result.output).toContain('ramp_order')
    expect(readdirSync(dir).sort()).toEqual(['Gemfile.lock', 'plans'])
  })
})

const djangoPlan = fileURLToPath(
  new URL(
    '../../../spec/vectors/migrate/compile/django_normalize_email/plan.yaml',
    import.meta.url,
  ),
)

const djangoApp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'benchdog-migrate-'))
  writeFileSync(join(dir, 'manage.py'), '')
  mkdirSync(join(dir, 'accounts/migrations'), { recursive: true })
  writeFileSync(join(dir, 'accounts/migrations/__init__.py'), '')
  writeFileSync(join(dir, 'accounts/migrations/0001_initial.py'), '')
  writeFileSync(join(dir, 'accounts/migrations/0002_user_locale.py'), '')
  return dir
}

describe('benchdog migrate for Django', () => {
  it('init shows how to add the ledger app', async () => {
    const result = await migrateInit({ dir: djangoApp() })
    expect(result.code).toBe(0)
    expect(result.output).toContain('"benchdog_migrate.django"')
  })

  it('compile writes the next migration of the app', async () => {
    const dir = djangoApp()
    const result = await migrateCompile({ dir, plan: djangoPlan })
    expect(result.code).toBe(0)
    const path = 'accounts/migrations/0003_benchdog_django_normalize_email_expand.py'
    expect(result.output).toContain(`wrote ${path}`)
    expect(readFileSync(join(dir, path), 'utf8')).toContain('[("accounts", "0002_user_locale")]')
  })

  it('compile --contract keeps the expand migration and adds the contract after it', async () => {
    const dir = djangoApp()
    await migrateCompile({ dir, plan: djangoPlan })
    writeFileSync(join(dir, 'accounts/migrations/0004_more.py'), '')
    const result = await migrateCompile({ dir, plan: djangoPlan, contract: true })
    expect(result.code).toBe(0)
    const names = readdirSync(join(dir, 'accounts/migrations')).sort()
    expect(names).toEqual([
      '0001_initial.py',
      '0002_user_locale.py',
      '0003_benchdog_django_normalize_email_expand.py',
      '0004_more.py',
      '0005_benchdog_django_normalize_email_contract.py',
      '__init__.py',
    ])
    expect(readFileSync(join(dir, 'accounts/migrations', names[4]!), 'utf8')).toContain(
      '[("accounts", "0004_more")]',
    )
  })

  it('compile takes the app directory from the option', async () => {
    const dir = djangoApp()
    mkdirSync(join(dir, 'apps/accounts/migrations'), { recursive: true })
    const result = await migrateCompile({ dir, plan: djangoPlan, appDir: 'apps/accounts' })
    expect(result.output).toContain(
      'wrote apps/accounts/migrations/0001_benchdog_django_normalize_email_expand.py',
    )
  })
})

describe('benchdog migrate for the SQL migrators', () => {
  const vector = (name: string): string =>
    fileURLToPath(
      new URL(`../../../spec/vectors/migrate/compile/${name}/plan.yaml`, import.meta.url),
    )
  const nodeApp = (dependency: string): string => {
    const dir = mkdtempSync(join(tmpdir(), 'benchdog-migrate-'))
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ dependencies: { [dependency]: '1' } }),
    )
    return dir
  }

  it('init finds Prisma in package.json and writes the ledger as SQL', async () => {
    const dir = nodeApp('@prisma/client')
    const result = await migrateInit({ dir, now: NOW })
    const path = 'prisma/migrations/20261212070000_create_benchdog_migrate_ledger/migration.sql'
    expect(result).toEqual({ code: 0, output: `wrote ${path}\n` })
    expect(readFileSync(join(dir, path), 'utf8')).toContain('CREATE TABLE "benchdog_migrations"')
    expect((await migrateInit({ dir, now: NOW })).output).toContain('The ledger migration is there')
  })

  it('init writes the ledger for the store and the directory of the options', async () => {
    const dir = nodeApp('kysely')
    const result = await migrateInit({ dir, now: NOW, store: 'mysql', migrationsDir: 'db/steps' })
    const path = 'db/steps/20261212070000_create_benchdog_migrate_ledger.ts'
    expect(result.output).toBe(`wrote ${path}\n`)
    expect(readFileSync(join(dir, path), 'utf8')).toContain('AUTO_INCREMENT')
    expect((await migrateInit({ dir, store: 'redis' })).code).toBe(1)
  })

  it('compile writes SQL files, and keeps the directory on a later compile', async () => {
    const dir = nodeApp('drizzle-orm')
    const options = { dir, plan: vector('drizzle_normalize_email'), now: NOW }
    const first = await migrateCompile({ ...options, migrationsDir: 'db/drizzle' })
    const expand = 'db/drizzle/20261212070000_benchdog_drizzle_normalize_email_expand/migration.sql'
    expect(first.output).toContain(`wrote ${expand}`)
    const second = await migrateCompile({
      ...options,
      contract: true,
      now: new Date(NOW.getTime() + 60_000),
    })
    expect(second.output).toContain(`wrote ${expand}`)
    expect(second.output).toContain(
      'wrote db/drizzle/20261212070101_benchdog_drizzle_normalize_email_contract/migration.sql',
    )
  })

  it('compile puts an Alembic migration after the head', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'benchdog-migrate-'))
    writeFileSync(join(dir, 'alembic.ini'), '[alembic]\n')
    const result = await migrateCompile({
      dir,
      plan: vector('alembic_normalize_email'),
      now: NOW,
      head: 'abc123',
    })
    expect(result.code).toBe(0)
    const path = 'alembic/versions/20261212070000_benchdog_alembic_normalize_email_expand.py'
    expect(readFileSync(join(dir, path), 'utf8')).toContain('down_revision = "abc123"')
  })
})

describe('benchdog migrate lint', () => {
  const rails = (body: string): string =>
    `class X < ActiveRecord::Migration[8.0]\n  def change\n    ${body}\n  end\nend\n`

  const railsApp = (files: Record<string, string>, lock = ''): string => {
    const dir = mkdtempSync(join(tmpdir(), 'benchdog-migrate-'))
    writeFileSync(join(dir, 'Gemfile.lock'), `GEM\n  specs:\n    railties (8.0.2)\n${lock}`)
    mkdirSync(join(dir, 'db/migrate'), { recursive: true })
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(dir, 'db/migrate', name), text)
    }
    return dir
  }
  const strong = '    strong_migrations (2.1.0)\n'

  it('passes a clean chain', async () => {
    const dir = railsApp({ '1_add.rb': rails('add_column :users, :locale, :string') }, strong)
    expect(await migrateLint({ dir })).toEqual({
      code: 0,
      output: '1 migrations, 0 errors, 0 warnings, 0 allowed.\n',
    })
  })

  it('gives each finding with its file and its code', async () => {
    const dir = railsApp(
      {
        '1_add.rb': rails('add_column :users, :locale, :string'),
        '2_fill.rb': rails('User.update_all(locale: "en")'),
        '3_drop.rb': rails('remove_column :users, :old'),
        '4_allowed.rb': `# benchdog:allow data_in_chain\n${rails('User.update_all(a: 1)')}`,
      },
      strong,
    )
    const result = await migrateLint({ dir })
    expect(result.code).toBe(1)
    expect(result.output).toContain('db/migrate/2_fill.rb: data_in_chain:')
    expect(result.output).toContain('db/migrate/3_drop.rb: destructive_pre_deploy:')
    expect(result.output).toContain('4 migrations, 2 errors, 0 warnings, 1 allowed.')
  })

  it('gives a warning when the wrapped linter is not in the app, and an error with strict', async () => {
    const dir = railsApp({})
    const result = await migrateLint({ dir })
    expect(result.code).toBe(0)
    expect(result.output).toContain('warning: linter_missing: strong_migrations')
    expect((await migrateLint({ dir, strict: true })).code).toBe(1)
  })

  it('checks only the new migrations with a base', async () => {
    const dir = railsApp(
      { '1_old.rb': rails('User.update_all(a: 1)'), '2_new.rb': rails('remove_column :a, :b') },
      strong,
    )
    const calls: string[][] = []
    const result = await migrateLint({
      dir,
      base: 'origin/main',
      run: (command, args) => {
        calls.push([command, ...args])
        return { code: 0, output: 'db/migrate/2_new.rb\nREADME.md\n' }
      },
    })
    expect(calls).toEqual([
      ['git', 'diff', '--name-only', '--diff-filter=A', '--relative', 'origin/main...HEAD'],
    ])
    expect(result.output).not.toContain('1_old.rb')
    expect(result.output).toContain('1 migrations, 1 errors')
  })

  it('reads the migrations of each Django app, and runs django-migration-linter', async () => {
    const dir = djangoApp()
    writeFileSync(join(dir, 'requirements.txt'), 'django-migration-linter==5.2.0\n')
    writeFileSync(
      join(dir, 'accounts/migrations/0002_user_locale.py'),
      'operations = [migrations.RunPython(fill)]\n',
    )
    mkdirSync(join(dir, '.venv/lib/x/migrations'), { recursive: true })
    writeFileSync(join(dir, '.venv/lib/x/migrations/0001_initial.py'), 'migrations.RunPython(f)')
    const calls: string[][] = []
    const result = await migrateLint({
      dir,
      runLinters: true,
      run: (command, args) => {
        calls.push([command, ...args])
        return { code: 1, output: 'accounts 0002 ERR\n' }
      },
    })
    expect(calls).toEqual([['python', 'manage.py', 'lintmigrations']])
    expect(result.code).toBe(1)
    expect(result.output).toContain('accounts/migrations/0002_user_locale.py: data_in_chain:')
    expect(result.output).toContain('error: linter_failed: django-migration-linter')
    expect(result.output).toContain('2 migrations, 2 errors')
  })

  it('refuses a directory that is not an app', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'benchdog-migrate-'))
    expect((await migrateLint({ dir })).code).toBe(2)
  })

  it('says that it does not read the migrations of another migrator', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'benchdog-migrate-'))
    expect(await migrateLint({ dir, migrator: 'flyway' })).toEqual({
      code: 2,
      output: 'migrate lint does not read flyway migrations yet.\n',
    })
    expect((await migrateLint({ dir })).output).toContain('did not find a Rails or a Django app')
  })

  it('fails with code 2 when git diff fails', async () => {
    const dir = railsApp({ '1_add.rb': rails('add_column :users, :locale, :string') }, strong)
    expect(
      await migrateLint({
        dir,
        base: 'origin/main',
        run: () => ({ code: 128, output: 'bad revision\n' }),
      }),
    ).toEqual({ code: 2, output: 'git diff failed: bad revision\n' })
  })
})
