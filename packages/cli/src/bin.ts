#!/usr/bin/env node
import { randomBytes } from 'node:crypto'
import { statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

import { ClickHouseClient, collectorYaml, migrate } from '@benchdog-ts/observe'
import type { EventsFile, ObserveRules } from '@benchdog-ts/core'
import type { OpenSearchSink } from '@benchdog-ts/observe'

import {
  eventsCodegen,
  findReferences,
  flagKeys,
  codeTelemetry,
  migrateCompile,
  migrateInit,
  migrateLint,
  parsePathMap,
  RAILWAY_CLICKHOUSE_HOST,
  railwaySpec,
  setReleaseCode,
  uploadSourceMaps,
} from './index.js'
import type { CodegenLanguage } from './index.js'
import { HELP } from './help.js'

const fail = (message: string): never => {
  process.stderr.write(`${message}\n`)
  process.exit(2)
}

/** The `--path` flags as paths under the root. Stops with a message for a bad path. */
function searchPaths(root: string, flags: string[] | undefined): string[] {
  return (flags ?? ['.']).map(path => {
    const rel = relative(root, resolve(root, path))
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))
      fail(`--path ${path} is not under ${root}`)
    if (!statSync(resolve(root, path), { throwIfNoEntry: false })?.isDirectory())
      fail(`--path ${path} is not a directory`)
    return rel || '.'
  })
}

/** Prints the references of each key as text. */
function printReferences(keys: string[], found: Awaited<ReturnType<typeof findReferences>>) {
  for (const key of keys) {
    const list = found[key]!
    if (list.length === 0) {
      process.stdout.write(`${key}  not used in code\n`)
      continue
    }
    process.stdout.write(`${key}  ${list.length} reference${list.length === 1 ? '' : 's'}\n`)
    for (const r of list) process.stdout.write(`    ${r.file}:${r.line}  ${r.text}\n`)
  }
}

async function refs(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      flags: { type: 'string' },
      dir: { type: 'string', default: '.' },
      path: { type: 'string', multiple: true },
      json: { type: 'boolean' },
      check: { type: 'boolean' },
    },
  })
  if (!values.flags) fail('refs needs --flags <flagset.json>')
  const root = resolve(values.dir!)
  const paths = searchPaths(root, values.path)
  const keys = await flagKeys(values.flags!)
  const found = await findReferences(root, keys, paths)
  const unused = keys.filter(key => found[key]!.length === 0).length
  if (values.json) {
    const report = { root, generatedAt: new Date().toISOString(), references: found }
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } else printReferences(keys, found)
  if (values.check && unused > 0) process.exit(1)
}

async function auditVerify(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: { api: { type: 'string' }, env: { type: 'string' }, token: { type: 'string' } },
  })
  if (!values.api || !values.env) fail('audit-verify needs --api <url> and --env <name>')
  const response = await fetch(
    `${values.api!.replace(/\/$/, '')}/environments/${encodeURIComponent(values.env!)}/audit/verify`,
    {
      headers: values.token ? { authorization: `Bearer ${values.token}` } : {},
    },
  )
  if (!response.ok) fail(`The API answered ${response.status}`)
  const result = (await response.json()) as { valid: boolean; seq?: number; error?: string }
  if (result.valid) {
    process.stdout.write(`The audit chain of ${values.env} is valid.\n`)
  } else {
    process.stdout.write(
      `The audit chain of ${values.env} is broken at entry ${result.seq}: ${result.error}.\n`,
    )
    process.exit(1)
  }
}

const COLLECTOR_FLAGS = {
  rules: { type: 'string' },
  config: { type: 'string' },
  database: { type: 'string', default: 'benchdog' },
  'keep-percent': { type: 'string' },
  'slow-ms': { type: 'string' },
  cors: { type: 'string', multiple: true },
} as const

type CollectorFlags = {
  rules?: string
  config?: string
  database?: string
  'keep-percent'?: string
  'slow-ms'?: string
  cors?: string[]
  opensearch?: string
  'opensearch-index'?: string
  'opensearch-auth'?: boolean
}

/** The OpenSearch log sink of the `--opensearch` flags, or nothing with no `--opensearch`. */
function openSearchOf(values: CollectorFlags): { opensearch?: OpenSearchSink } {
  if (!values.opensearch) {
    if (values['opensearch-index'] || values['opensearch-auth']) {
      fail('--opensearch-index and --opensearch-auth need --opensearch <url>')
    }
    return {}
  }
  const auth = values['opensearch-auth']
    ? { username: '${env:OPENSEARCH_USER}', password: '${env:OPENSEARCH_PASSWORD}' }
    : {}
  return {
    opensearch: {
      endpoint: values.opensearch,
      ...optional('index', values['opensearch-index']),
      ...auth,
    },
  }
}

/** `{ [key]: value }` when the flag has a value, else nothing. */
const optional = <K extends string>(key: K, value: string | undefined) =>
  (value ? { [key]: value } : {}) as { [P in K]?: string }

/** A number flag of 0 or more, or `undefined` when the flag is not set. */
function numberFlag(name: string, text: string | undefined): number | undefined {
  if (text === undefined) return undefined
  const n = Number(text)
  if (!Number.isFinite(n) || n < 0) fail(`--${name} must be a number of 0 or more`)
  return n
}

/** The rules and the events file of the `--config` and `--rules` flags. */
function readRules(values: CollectorFlags): { rules?: ObserveRules; events: EventsFile | null } {
  let rules: ObserveRules | undefined
  let events: EventsFile | null = null
  if (values.config) {
    const config = JSON.parse(readFileSync(values.config, 'utf8')) as {
      rules?: ObserveRules
      events?: EventsFile | null
    }
    rules = config.rules
    events = config.events ?? null
  }
  if (values.rules) {
    const doc = JSON.parse(readFileSync(values.rules, 'utf8')) as ObserveRules & {
      rules?: ObserveRules
    }
    rules = doc.rules ?? doc
  }
  return { ...(rules ? { rules } : {}), events }
}

/** The sampling of the `--keep-percent` and `--slow-ms` flags. */
function samplingOf(values: CollectorFlags) {
  const keepPercent = numberFlag('keep-percent', values['keep-percent'])
  const slowMs = numberFlag('slow-ms', values['slow-ms'])
  return {
    ...(keepPercent === undefined ? {} : { keepPercent }),
    ...(slowMs === undefined ? {} : { slowMs }),
  }
}

/** The Collector config (YAML) of the flags of `collector-config`, for a ClickHouse endpoint. */
function collectorYamlOf(values: CollectorFlags, endpoint: string): string {
  const { rules, events } = readRules(values)
  const sampling = samplingOf(values)
  const sink = openSearchOf(values)
  try {
    return collectorYaml({
      clickhouse: {
        endpoint,
        database: values.database!,
        username: '${env:CLICKHOUSE_USER}',
        password: '${env:CLICKHOUSE_PASSWORD}',
      },
      ...(rules ? { rules } : {}),
      ...(events ? { events } : {}),
      sampling,
      ...(values.cors ? { otlp: { corsOrigins: values.cors } } : {}),
      ...sink,
    })
  } catch (e) {
    return fail((e as Error).message)
  }
}

function collectorConfigCommand(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      ...COLLECTOR_FLAGS,
      clickhouse: { type: 'string', default: 'tcp://clickhouse:9000' },
      opensearch: { type: 'string' },
      'opensearch-index': { type: 'string' },
      'opensearch-auth': { type: 'boolean' },
    },
  })
  process.stdout.write(collectorYamlOf(values, values.clickhouse))
}

function deploy(argv: string[]) {
  const [target, ...args] = argv
  if (target !== 'railway') fail('deploy needs a target: railway')
  const { values } = parseArgs({
    args,
    options: {
      ...COLLECTOR_FLAGS,
      project: { type: 'string' },
      environment: { type: 'string' },
      domain: { type: 'string' },
      repo: { type: 'string', default: 'joegaudet/benchdog' },
      'public-clickhouse': { type: 'boolean' },
    },
  })
  if (!values.project || !values.environment) {
    fail('deploy railway needs --project <id> and --environment <id>')
  }
  const spec = railwaySpec({
    projectId: values.project!,
    environmentId: values.environment!,
    password: process.env.CLICKHOUSE_PASSWORD || randomBytes(32).toString('hex'),
    collectorYaml: collectorYamlOf(values, `tcp://${RAILWAY_CLICKHOUSE_HOST}:9000`),
    repo: values.repo,
    publicClickhouse: Boolean(values['public-clickhouse']),
    ...(values.domain ? { domain: values.domain } : {}),
  })
  process.stdout.write(`${JSON.stringify(spec, null, 2)}\n`)
  process.stderr.write(
    'The spec has the ClickHouse password. Keep it secret, and do not commit it.\n',
  )
}

const SCHEMA_FLAGS = {
  url: { type: 'string' },
  sql: { type: 'boolean' },
  database: { type: 'string', default: 'benchdog' },
  'traces-days': { type: 'string' },
  'logs-days': { type: 'string' },
  'events-days': { type: 'string' },
  'rejects-days': { type: 'string' },
  'replays-days': { type: 'string' },
} as const

const RETENTION_KINDS = ['traces', 'logs', 'events', 'rejects', 'replays'] as const

/** The retention of the `--<kind>-days` flags that are set. */
function retentionOf(values: { [K in `${(typeof RETENTION_KINDS)[number]}-days`]?: string }) {
  const set = RETENTION_KINDS.filter(kind => values[`${kind}-days`] !== undefined)
  return Object.fromEntries(set.map(kind => [`${kind}Days`, Number(values[`${kind}-days`])]))
}

async function migrateCommand(argv: string[]) {
  const { values } = parseArgs({ args: argv, options: SCHEMA_FLAGS })
  if (!values.url && !values.sql) fail('migrate needs --url <url> or --sql')
  const retention = retentionOf(values)
  // --sql prints each statement, for clickhouse-client in a private network, and sends nothing.
  const print: typeof fetch = async (_url, init) => {
    process.stdout.write(`${String(init?.body)};\n`)
    return new Response('')
  }
  try {
    await migrate(
      new ClickHouseClient({
        url: values.url ?? 'http://localhost:8123',
        database: values.database!,
        ...(values.sql ? { fetch: print } : {}),
      }),
      retention,
    )
    if (!values.sql) process.stdout.write(`The ${values.database} schema is up to date.\n`)
  } catch (e) {
    fail((e as Error).message)
  }
}

function events(argv: string[]) {
  const [sub, ...args] = argv
  if (sub !== 'codegen') fail('events needs a command: codegen')
  const { values } = parseArgs({
    args,
    options: { schema: { type: 'string' }, lang: { type: 'string' } },
  })
  if (!values.schema) fail('events codegen needs --schema <benchdog.events.json>')
  const lang = values.lang as CodegenLanguage
  if (!['ts', 'ruby', 'python'].includes(lang)) fail('--lang must be ts, ruby or python')
  try {
    const file = JSON.parse(readFileSync(values.schema!, 'utf8')) as EventsFile
    process.stdout.write(eventsCodegen(file, lang))
  } catch (e) {
    fail((e as Error).message)
  }
}

async function sourcemaps(argv: string[]) {
  const [sub, ...args] = argv
  if (sub !== 'upload') fail('sourcemaps needs a command: upload')
  const { values } = parseArgs({
    args,
    options: {
      api: { type: 'string' },
      env: { type: 'string' },
      release: { type: 'string' },
      dir: { type: 'string' },
      prefix: { type: 'string' },
      token: { type: 'string' },
      reason: { type: 'string' },
    },
  })
  if (!values.api || !values.env || !values.release || !values.dir) {
    fail('sourcemaps upload needs --api <url>, --env <name>, --release <release> and --dir <dir>')
  }
  try {
    const files = await uploadSourceMaps({
      api: values.api!,
      environment: values.env!,
      release: values.release!,
      dir: values.dir!,
      ...optional('prefix', values.prefix),
      ...optional('token', values.token),
      ...optional('reason', values.reason),
    })
    process.stdout.write(`Uploaded ${files.length} source maps for ${values.release}.\n`)
  } catch (e) {
    fail((e as Error).message)
  }
}

/** The `--path-map` flags as path maps. */
function pathMapsOf(texts: string[] | undefined) {
  return (texts ?? []).map(text => {
    const map = parsePathMap(text)
    return map ?? fail(`--path-map ${text} must be <from>=<to>`)
  })
}

/** The release and the flags of `releases set`. Stops with a message when one is missing. */
function releaseArgs(argv: string[]) {
  const [sub, release, ...args] = argv
  if (sub !== 'set' || !release || release.startsWith('--')) fail('releases needs: set <release>')
  const { values } = parseArgs({
    args,
    options: {
      api: { type: 'string' },
      env: { type: 'string' },
      service: { type: 'string' },
      repo: { type: 'string' },
      commit: { type: 'string' },
      'path-map': { type: 'string', multiple: true },
      token: { type: 'string' },
      reason: { type: 'string' },
    },
  })
  if (!values.api || !values.env || !values.service || !values.reason) {
    fail('releases set needs --api <url>, --env <name>, --service <name> and --reason <text>')
  }
  return { release: release!, values }
}

async function releases(argv: string[]) {
  const { release, values } = releaseArgs(argv)
  const pathMaps = pathMapsOf(values['path-map'])
  try {
    const line = await setReleaseCode({
      api: values.api!,
      environment: values.env!,
      release,
      service: values.service!,
      pathMaps,
      reason: values.reason!,
      ...optional('repositoryUrl', values.repo),
      ...optional('commit', values.commit),
      ...optional('token', values.token),
    })
    process.stdout.write(`${line}\n`)
  } catch (e) {
    fail((e as Error).message)
  }
}

/** The `--days` flag of `code`. */
function codeDays(text: string): number {
  const days = Number(text)
  if (![1, 7, 14].includes(days)) fail('--days must be 1, 7 or 14')
  return days
}

async function code(argv: string[]) {
  const [target, ...args] = argv
  if (!target || target.startsWith('--')) fail('code needs a file: benchdog code <file>[:<line>]')
  const { values } = parseArgs({
    args,
    options: {
      api: { type: 'string' },
      env: { type: 'string', default: 'production' },
      days: { type: 'string', default: '7' },
      json: { type: 'boolean' },
      token: { type: 'string' },
    },
  })
  if (!values.api) fail('code needs --api <url>')
  const result = await codeTelemetry({
    api: values.api!,
    environment: values.env!,
    target: target!,
    days: codeDays(values.days),
    json: Boolean(values.json),
    ...(values.token ? { token: values.token } : {}),
  })
  if (result.code === 2) fail(result.output.trim())
  process.stdout.write(result.output)
  if (result.code) process.exit(result.code)
}

type MigratePlanFlags = {
  dir?: string
  migrator?: string
  'rails-version'?: string
  model?: string
  contract?: boolean
  app?: string
  'app-dir'?: string
  base?: string
  strict?: boolean
  'run-linters'?: boolean
  store?: string
  'migrations-dir'?: string
  head?: string
}

function migrateInitOf(values: MigratePlanFlags, dir: string) {
  return migrateInit({
    dir,
    ...optional('migrator', values.migrator),
    ...optional('railsVersion', values['rails-version']),
    ...optional('store', values.store),
    ...optional('migrationsDir', values['migrations-dir']),
    ...optional('head', values.head),
  })
}

async function migrateLintOf(values: MigratePlanFlags, dir: string) {
  const result = await migrateLint({
    dir,
    ...optional('migrator', values.migrator),
    ...optional('base', values.base),
    ...(values.strict ? { strict: true } : {}),
    ...(values['run-linters'] ? { runLinters: true } : {}),
  })
  if (result.code === 2) fail(result.output.trim())
  return result
}

function migrateCompileOf({ sub, values, dir, plan }: PlanRun) {
  if (!plan) fail(`migrate ${sub} needs a plan file`)
  return migrateCompile({
    dir,
    plan: resolve(plan!),
    check: sub === 'check',
    ...(values.contract ? { contract: true } : {}),
    ...optional('model', values.model),
    ...optional('railsVersion', values['rails-version']),
    ...optional('app', values.app),
    ...optional('appDir', values['app-dir']),
    ...optional('migrationsDir', values['migrations-dir']),
    ...optional('head', values.head),
  })
}

const MIGRATE_PLAN_OPTIONS = {
  dir: { type: 'string', default: '.' },
  migrator: { type: 'string' },
  'rails-version': { type: 'string' },
  model: { type: 'string' },
  contract: { type: 'boolean' },
  app: { type: 'string' },
  'app-dir': { type: 'string' },
  base: { type: 'string' },
  strict: { type: 'boolean' },
  'run-linters': { type: 'boolean' },
  store: { type: 'string' },
  'migrations-dir': { type: 'string' },
  head: { type: 'string' },
} as const

interface PlanRun {
  sub: string
  values: MigratePlanFlags
  dir: string
  plan: string | undefined
}

type PlanCommand = (run: PlanRun) => Promise<{ code: number; output: string }>

const MIGRATE_PLAN_RUNNERS = new Map<string, PlanCommand>([
  ['init', ({ values, dir }) => migrateInitOf(values, dir)],
  ['lint', ({ values, dir }) => migrateLintOf(values, dir)],
  ['compile', migrateCompileOf],
  ['check', migrateCompileOf],
])

async function migratePlans(argv: string[]) {
  const [sub = '', ...args] = argv
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: MIGRATE_PLAN_OPTIONS,
  })
  const run = MIGRATE_PLAN_RUNNERS.get(sub)
  if (!run) return fail('migrate needs a command: init, compile, check or lint')
  const result = await run({ sub, values, dir: resolve(values.dir!), plan: positionals[0] })
  process.stdout.write(result.output)
  if (result.code) process.exit(result.code)
}

// `benchdog migrate` with one of these words is Benchdog Migrate. With flags only, it is the
// ClickHouse schema of Benchdog Observe.
const MIGRATE_PLAN_COMMANDS = new Set(['init', 'compile', 'lint', 'check'])

const COMMANDS = new Map<string, (argv: string[]) => void | Promise<void>>([
  ['refs', refs],
  ['audit-verify', auditVerify],
  ['collector-config', collectorConfigCommand],
  ['deploy', deploy],
  [
    'migrate',
    argv => (MIGRATE_PLAN_COMMANDS.has(argv[0] ?? '') ? migratePlans : migrateCommand)(argv),
  ],
  ['events', events],
  ['sourcemaps', sourcemaps],
  ['releases', releases],
  ['code', code],
])
const HELP_COMMANDS = new Set(['help', '--help', '-h'])

/** The message of an error, with its cause: `fetch` tells the reason only there. */
function messageOf(error: unknown): string {
  const { message, cause } = error as Error
  return cause instanceof Error && cause.message ? `${message}: ${cause.message}` : message
}

async function main([command, ...rest]: string[]) {
  if (command === undefined || HELP_COMMANDS.has(command)) return void process.stdout.write(HELP)
  const run = COMMANDS.get(command)
  if (!run) return fail(`benchdog has no command ${command}. For the commands, run: benchdog help`)
  try {
    await run(rest)
  } catch (e) {
    // The exit code 1 is the answer of a check, for example a broken audit chain.
    fail(messageOf(e))
  }
}

await main(process.argv.slice(2))
