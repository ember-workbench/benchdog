import { spawnSync } from 'node:child_process'
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'

import {
  SQL_DIRS,
  SQL_MIGRATORS,
  WRAPPED_LINTERS,
  compilePlan,
  djangoModelOf,
  initFiles,
  lintMigration,
  manifestPath,
} from '@benchdog-ts/migrate/compiler'
import type { LintMigrator, Manifest } from '@benchdog-ts/migrate/compiler'

export interface MigrateResult {
  /** 0 for success, 1 for a plan with problems. */
  code: number
  output: string
}

export interface MigrateInitOptions {
  dir: string
  /** The default comes from the files of the app: `manage.py` is Django. */
  migrator?: string
  railsVersion?: string
  /** The SQL migrators: `postgres`, `mysql` or `sqlite`. The default is `postgres`. */
  store?: string
  /** The SQL migrators: the directory of the migrations, from the root of the app. */
  migrationsDir?: string
  /** Alembic: the revision that is the head now. */
  head?: string
  now?: Date
}

export interface MigrateCompileOptions {
  dir: string
  plan: string
  contract?: boolean
  model?: string
  railsVersion?: string
  /** Django: the label of the app that has the model. */
  app?: string
  /** Django: the directory of the app, from the root of the project. */
  appDir?: string
  /** The SQL migrators: the directory of the migrations, from the root of the app. */
  migrationsDir?: string
  /** Alembic: the revision that is the head now. */
  head?: string
  /** Check the plan and print the result. Do not write a file. */
  check?: boolean
  now?: Date
}

async function write(dir: string, path: string, content: string): Promise<void> {
  const target = join(dir, path)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content)
}

/** The Rails version of the app, from `Gemfile.lock`, as `7.1`. */
async function railsVersionOf(dir: string): Promise<string | undefined> {
  try {
    const lock = await readFile(join(dir, 'Gemfile.lock'), 'utf8')
    const match = /^ {4}(?:railties|activerecord) \((\d+)\.(\d+)\./m.exec(lock)
    return match ? `${match[1]}.${match[2]}` : undefined
  } catch {
    return undefined
  }
}

/** The migration versions of the app: the digits at the start of each file in db/migrate. */
async function takenVersions(dir: string, migrations = 'db/migrate'): Promise<string[]> {
  try {
    const names = await readdir(join(dir, migrations))
    return names.flatMap(name => /^(\d+)_/.exec(name)?.[1] ?? [])
  } catch {
    return []
  }
}

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  )

/** The migrator of an app, from its files: `manage.py` is Django, `Gemfile` is Rails. */
export async function detectMigrator(dir: string): Promise<LintMigrator | undefined> {
  if (await exists(join(dir, 'manage.py'))) return 'django'
  if ((await exists(join(dir, 'Gemfile'))) || (await exists(join(dir, 'Gemfile.lock')))) {
    return 'rails'
  }
  return undefined
}

type SqlMigrator = (typeof SQL_MIGRATORS)[number]

const sqlMigratorOf = (name: string | undefined): SqlMigrator | undefined =>
  SQL_MIGRATORS.find(migrator => migrator === name)

/**
 * A migrator that takes SQL, from the files of the app: `alembic.ini` is Alembic, and a
 * dependency in `package.json` is Prisma, Drizzle or Kysely.
 */
export async function detectSqlMigrator(dir: string): Promise<SqlMigrator | undefined> {
  if (await exists(join(dir, 'alembic.ini'))) return 'alembic'
  const names = await packageNames(dir)
  if ('prisma' in names || '@prisma/client' in names) return 'prisma'
  if ('drizzle-orm' in names) return 'drizzle'
  if ('kysely' in names) return 'kysely'
  return undefined
}

/** The dependencies of `package.json`, by name. */
async function packageNames(dir: string): Promise<object> {
  try {
    const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    return { ...manifest.dependencies, ...manifest.devDependencies }
  } catch {
    return {} // No package.json.
  }
}

const STORES = ['postgres', 'mysql', 'sqlite'] as const

/** The name of the ledger migration that is in the folder, if there is one. */
async function findLedger(
  dir: string,
  folder: string,
  isLedger: (name: string) => boolean,
): Promise<string | undefined> {
  try {
    return (await readdir(join(dir, folder))).find(isLedger)
  } catch {
    return undefined // No migrations folder yet.
  }
}

/** Writes the files and gives the result of `benchdog migrate init`. */
async function writeInitFiles(
  dir: string,
  files: { path: string; content: string }[],
): Promise<MigrateResult> {
  for (const file of files) await write(dir, file.path, file.content)
  return { code: 0, output: files.map(file => `wrote ${file.path}\n`).join('') }
}

/** `benchdog migrate init` for a migrator that takes SQL. */
async function sqlInit(options: MigrateInitOptions, migrator: SqlMigrator): Promise<MigrateResult> {
  const store = STORES.find(name => name === (options.store ?? 'postgres'))
  if (!store) return { code: 1, output: `The store ${options.store} has no SQL dialect.\n` }
  const migrations = options.migrationsDir ?? SQL_DIRS[migrator]
  const found = await findLedger(options.dir, migrations, name =>
    name.includes('_create_benchdog_migrate_ledger'),
  )
  if (found) return { code: 0, output: `The ledger migration is there: ${migrations}/${found}\n` }
  const files = initFiles({
    migrator,
    store,
    dir: migrations,
    taken: await takenVersions(options.dir, migrations),
    latest: options.head ?? null,
    ...(options.now ? { now: options.now } : {}),
  })
  return writeInitFiles(options.dir, files)
}

/** The names of the migrations of a Django app, with no `.py`, in order. */
async function djangoMigrations(dir: string, appDir: string): Promise<string[]> {
  try {
    const names = await readdir(join(dir, appDir, 'migrations'))
    return names
      .filter(name => /^\d+_.*\.py$/.test(name))
      .map(name => name.slice(0, -3))
      .sort()
  } catch {
    return []
  }
}

const DJANGO_INIT = `The ledger of Django is an app of the benchdog-migrate package.
1. Install it: pip install "benchdog-migrate[django]"
2. Add "benchdog_migrate.django" to INSTALLED_APPS.
3. Run: python manage.py migrate benchdog_migrate
`

/** `benchdog migrate init` for Rails. */
async function railsInit(options: MigrateInitOptions): Promise<MigrateResult> {
  const found = await findLedger(options.dir, 'db/migrate', name =>
    name.endsWith('_create_benchdog_migrate_ledger.rb'),
  )
  if (found) return { code: 0, output: `The ledger migration is there: db/migrate/${found}\n` }
  const railsVersion = options.railsVersion ?? (await railsVersionOf(options.dir))
  const files = initFiles({
    migrator: 'rails',
    taken: await takenVersions(options.dir),
    ...(options.now ? { now: options.now } : {}),
    ...(railsVersion ? { railsVersion } : {}),
  })
  return writeInitFiles(options.dir, files)
}

/** `benchdog migrate init`: writes the migration that makes the ledger tables. */
export async function migrateInit(options: MigrateInitOptions): Promise<MigrateResult> {
  const migrator =
    options.migrator ??
    (await detectMigrator(options.dir)) ??
    (await detectSqlMigrator(options.dir)) ??
    'rails'
  if (migrator === 'django') return { code: 0, output: DJANGO_INIT }
  const sql = sqlMigratorOf(migrator)
  if (sql) return sqlInit(options, sql)
  if (migrator !== 'rails') {
    return { code: 1, output: `The migrator ${migrator} is not available yet.\n` }
  }
  return railsInit(options)
}

type Plan = Extract<ReturnType<typeof compilePlan>, { ok: true }>

/** The text of the problems of a plan, as a failed result. */
function planProblems(problems: { code: string; message: string }[]): MigrateResult {
  const lines = problems.map(problem => `  ${problem.code}: ${problem.message}\n`)
  return { code: 1, output: `The plan has problems:\n${lines.join('')}` }
}

/** The manifest of the last compile of a plan, or `null` for the first compile. */
async function readPrevious(dir: string, planId: string): Promise<Manifest | null> {
  try {
    return JSON.parse(await readFile(join(dir, manifestPath(planId)), 'utf8')) as Manifest
  } catch {
    return null // The first compile of this plan.
  }
}

/** The options of the compiler for a Django plan. */
async function djangoHost(
  options: MigrateCompileOptions,
  first: Plan,
  previous: Manifest | null,
): Promise<object> {
  const app = options.app ?? previous?.host.app ?? djangoModelOf(first.plan.source.table).app
  const appDir = options.appDir ?? previous?.host.appDir ?? app
  const names = await djangoMigrations(options.dir, appDir)
  return { app, appDir, latest: names.at(-1) ?? null, taken: names }
}

/** The folder of the migrations, and the options of the compiler for a plan with SQL. */
function sqlHost(
  options: MigrateCompileOptions,
  first: Plan,
  previous: Manifest | null,
): { migrations: string; sql: object } {
  const sqlMigrator = sqlMigratorOf(first.plan.adapter.migrator)
  if (!sqlMigrator) return { migrations: 'db/migrate', sql: {} }
  const migrations = options.migrationsDir ?? previous?.host.dir ?? SQL_DIRS[sqlMigrator]
  return { migrations, sql: { dir: migrations, latest: options.head ?? null } }
}

/** The options of the compiler that come from the options of the command. */
function compilerOptions(options: MigrateCompileOptions, railsVersion: string | undefined) {
  return {
    ...(options.now ? { now: options.now } : {}),
    ...(options.contract ? { contract: true } : {}),
    ...(options.model ? { model: options.model } : {}),
    ...(railsVersion ? { railsVersion } : {}),
  }
}

/** `benchdog migrate compile`: checks a plan and writes its files into the app. */
export async function migrateCompile(options: MigrateCompileOptions): Promise<MigrateResult> {
  const text = await readFile(options.plan, 'utf8')
  // The id of the plan gives the path of the last manifest. Read it with a first compile.
  const first = compilePlan(text, { now: new Date(0) })
  if (!first.ok) return planProblems(first.problems)
  if (options.check) {
    return {
      code: 0,
      output: `The plan ${first.plan.id} is valid. Hash: ${first.manifest.planHash}\n`,
    }
  }
  const previous = await readPrevious(options.dir, first.plan.id)
  const railsVersion = options.railsVersion ?? (await railsVersionOf(options.dir))
  const django =
    first.plan.adapter.migrator === 'django' ? await djangoHost(options, first, previous) : {}
  const { migrations, sql } = sqlHost(options, first, previous)
  const result = compilePlan(text, {
    previous,
    taken: await takenVersions(options.dir, migrations),
    ...sql,
    ...django,
    ...compilerOptions(options, railsVersion),
  })
  if (!result.ok) return planProblems(result.problems)
  for (const file of result.files) await write(options.dir, file.path, file.content)
  const output = [
    ...result.warnings.map(warning => `warning: ${warning}\n`),
    ...result.files.map(file => `wrote ${file.path}\n`),
    `Plan hash: ${result.manifest.planHash}\n`,
  ]
  return { code: 0, output: output.join('') }
}

export interface MigrateLintOptions {
  dir: string
  migrator?: string
  /** Check only the migration files that are new after this git ref. */
  base?: string
  /** A linter that is not there is an error, not a warning. */
  strict?: boolean
  /** Also run the wrapped linters that have a command. */
  runLinters?: boolean
  /** Runs a command. The tests replace it. */
  run?: (command: string, args: string[], cwd: string) => { code: number; output: string }
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', 'venv', 'site-packages', 'vendor'])

async function walk(dir: string, found: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) await walk(join(dir, entry.name), found)
    } else found.push(join(dir, entry.name))
  }
  return found
}

/** The migration files of an app, as paths from its root. */
async function migrationFiles(dir: string, migrator: LintMigrator): Promise<string[]> {
  if (migrator === 'rails') {
    try {
      const names = await readdir(join(dir, 'db/migrate'))
      return names
        .filter(name => /^\d+_.*\.rb$/.test(name))
        .sort()
        .map(name => `db/migrate/${name}`)
    } catch {
      return []
    }
  }
  const all = await walk(dir)
  return all
    .map(path => relative(dir, path).split('\\').join('/'))
    .filter(path => /(^|\/)migrations\/\d+_[^/]*\.py$/.test(path))
    .sort()
}

const spawnRun = (
  command: string,
  args: string[],
  cwd: string,
): { code: number; output: string } => {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' })
  if (result.error) return { code: 127, output: `${result.error.message}\n` }
  return { code: result.status ?? 1, output: `${result.stdout}${result.stderr}` }
}

const DEPENDENCY_FILES = [
  'Gemfile.lock',
  'requirements.txt',
  'requirements-dev.txt',
  'requirements/dev.txt',
  'pyproject.toml',
  'uv.lock',
  'poetry.lock',
  'Pipfile',
]

/** The result for a migrator that `migrate lint` cannot read. */
function unreadable(migrator: string | undefined): MigrateResult {
  return {
    code: 2,
    output: migrator
      ? `migrate lint does not read ${migrator} migrations yet.\n`
      : 'migrate lint did not find a Rails or a Django app. Use --migrator.\n',
  }
}

/** The text of the dependency files of the app. */
async function dependencyText(dir: string): Promise<string> {
  let text = ''
  for (const name of DEPENDENCY_FILES) {
    try {
      text += await readFile(join(dir, name), 'utf8')
    } catch {
      // The app does not have this file.
    }
  }
  return text
}

/** The findings of the rules for each migration file. */
async function lintFiles(
  dir: string,
  files: string[],
  migrator: 'rails' | 'django',
): Promise<{ lines: string[]; errors: number; allowed: number }> {
  const lines: string[] = []
  let errors = 0
  let allowed = 0
  for (const file of files) {
    const report = lintMigration(await readFile(join(dir, file), 'utf8'), migrator)
    for (const finding of report.findings) {
      if (finding.allowed) allowed++
      else {
        errors++
        lines.push(`${file}: ${finding.code}: ${finding.message}\n`)
      }
    }
  }
  return { lines, errors, allowed }
}

/** The check that the wrapped linters are in the app. */
function checkLinters(
  options: MigrateLintOptions,
  migrator: 'rails' | 'django',
  dependencies: string,
): { lines: string[]; errors: number; warnings: number } {
  const missing = options.strict ? 'error' : 'warning'
  const lines: string[] = []
  const counts = { error: 0, warning: 0 }
  for (const linter of WRAPPED_LINTERS[migrator]) {
    if (!linter.evidence.test(dependencies)) {
      counts[missing]++
      lines.push(
        `${missing}: linter_missing: ${linter.name} is not in the app. ${linter.install}\n`,
      )
    } else if (linter.name === 'django-migration-linter' && options.runLinters) {
      const failure = runDjangoLinter(options)
      if (failure === undefined) continue
      counts.error++
      lines.push(failure)
    }
  }
  return { lines, errors: counts.error, warnings: counts.warning }
}

/** Runs django-migration-linter. Gives the text of a failure, else `undefined`. */
function runDjangoLinter(options: MigrateLintOptions): string | undefined {
  const run = options.run ?? spawnRun
  const result = run('python', ['manage.py', 'lintmigrations'], options.dir)
  if (result.code === 0) return undefined
  return `error: linter_failed: django-migration-linter\n${result.output}`
}

/** The files that are new after the git ref, or the text of the git failure. */
function newFiles(
  files: string[],
  base: string,
  options: MigrateLintOptions,
): { files: string[] } | { failure: string } {
  const diff = (options.run ?? spawnRun)(
    'git',
    ['diff', '--name-only', '--diff-filter=A', '--relative', `${base}...HEAD`],
    options.dir,
  )
  if (diff.code !== 0) return { failure: `git diff failed: ${diff.output}` }
  const added = new Set(diff.output.split('\n').map(line => line.trim()))
  return { files: files.filter(file => added.has(file)) }
}

/**
 * `benchdog migrate lint`: the rules for the migration chain of an app. A data change does
 * not go in the chain. A removal is a post-deploy migration. It also checks that the wrapped
 * linter of the migrator is there.
 */
export async function migrateLint(options: MigrateLintOptions): Promise<MigrateResult> {
  const migrator = options.migrator ?? (await detectMigrator(options.dir))
  if (migrator !== 'rails' && migrator !== 'django') return unreadable(migrator)
  let files = await migrationFiles(options.dir, migrator)
  if (options.base) {
    const added = newFiles(files, options.base, options)
    if ('failure' in added) return { code: 2, output: added.failure }
    files = added.files
  }
  const found = await lintFiles(options.dir, files, migrator)
  const linters = checkLinters(options, migrator, await dependencyText(options.dir))
  const errors = found.errors + linters.errors
  const summary = `${files.length} migrations, ${errors} errors, ${linters.warnings} warnings, ${found.allowed} allowed.\n`
  return { code: errors > 0 ? 1 : 0, output: [...found.lines, ...linters.lines, summary].join('') }
}
