#!/usr/bin/env node
import { randomBytes } from 'node:crypto'
import { statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

import { ClickHouseClient, collectorYaml, migrate } from '@benchdog-ts/observe'
import type { EventsFile, ObserveRules } from '@benchdog-ts/core'

import {
  eventsCodegen,
  findReferences,
  flagKeys,
  codeTelemetry,
  parsePathMap,
  RAILWAY_CLICKHOUSE_HOST,
  railwaySpec,
  setReleaseCode,
  uploadSourceMaps,
} from './index.js'
import type { CodegenLanguage } from './index.js'

const HELP = `benchdog: the Benchdog command line

  benchdog refs --flags <flagset.json> [--dir <path>] [--path <dir>]... [--json] [--check]
      Finds each flag key in the code. --check fails when a flag is not used in code.
      --path limits the search to a directory under --dir (repeat it for more directories).
      --json prints { root, generatedAt, references } for the admin API \`references\` option.
      Get a flag set from the API: GET /benchdog/api/environments/<env>/flags

  benchdog audit-verify --api <url> --env <name> [--token <token>]
      Checks the audit hash chain of an environment through the API.

  benchdog events codegen --schema <benchdog.events.json> --lang <ts|ruby|python>
      Prints types for the events: a TypeScript interface, Ruby classes or Python dataclasses.
      Send a Ruby or Python event with tracker.track_event(event).

  benchdog sourcemaps upload --api <url> --env <name> --release <release> --dir <build dir>
      [--prefix <url path>] [--token <token>] [--reason <text>]
      Uploads each .js.map file under --dir for the release (the release of the RUM). The file
      of a map is --prefix and its path under --dir, with no .map (--prefix assets/ gives
      assets/app-3f9a2c1d.js). The server applies the maps to the stack traces of the issues.

  benchdog releases set <release> --api <url> --env <name> --service <name> --reason <text>
      [--repo <url>] [--commit <sha>] [--path-map <from>=<to>]... [--token <token>]
      Sets the repository, the commit and the path maps of a service in a release, for the code
      links of the dashboard. With no --repo or --commit, it reads git remote get-url origin and
      git rev-parse HEAD. An SSH remote becomes its https URL. --path-map /app/=api/ changes the
      path /app/x.rb of a stack frame into api/x.rb in the repository.

  benchdog code <file>[:<line>] --api <url> [--env <name>] [--days 1|7|14] [--json] [--token <token>]
      Prints the spans, errors and logs of a file or a line of code, and the link of the Code page.
      An absolute path becomes relative to the git root of the current folder.

  benchdog collector-config [--config <config.json>] [--rules <rules.json>]
      [--clickhouse <tcp://host:9000>]
      [--database <name>] [--keep-percent <n>] [--slow-ms <n>] [--cors <origin>]...
      Prints the OTel Collector config (YAML) with the Observe redaction rules. The rules file is
      the rules object, or a client payload (GET /benchdog/api/client) that has a rules field.
      --config is GET /benchdog/api/observe/config: the rules and the events file. The Collector
      then sends the events that fail the events file to the rejects table.
      ClickHouse user and password come from $CLICKHOUSE_USER and $CLICKHOUSE_PASSWORD.

  benchdog deploy railway --project <id> --environment <id> [--domain <host>]
      [--repo <owner/name>] [--public-clickhouse] [--config <config.json>] [--rules <rules.json>]
      [--cors <origin>]... [--keep-percent <n>] [--slow-ms <n>]
      Prints a Railyard spec (JSON) for ClickHouse and the Collector on Railway. Deploy it with
      railyard deploy <spec.json>. The ClickHouse password is $CLICKHOUSE_PASSWORD, or a new
      random one. The spec has the password: do not commit it. --domain is a custom domain for
      the Collector. Railway builds the Collector from the default branch of --repo (default
      joegaudet/benchdog). ClickHouse is private, on clickhouse.railway.internal; with
      --public-clickhouse its HTTP interface also gets a public domain. The other flags are the
      flags of collector-config.

  benchdog migrate (--url <http(s)://user:password@host:8123> | --sql) [--database <name>]
      [--traces-days <n>] [--logs-days <n>] [--events-days <n>] [--rejects-days <n>]
      [--replays-days <n>]
      Applies the Benchdog schema and the retention over the ClickHouse HTTP interface. Each
      statement is idempotent. --sql prints the statements for clickhouse-client and sends
      nothing, for a ClickHouse in a private network:
      benchdog migrate --sql | railway ssh --service clickhouse -- sh -c 'clickhouse-client
        --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --multiquery'

`

const fail = (message: string): never => {
  process.stderr.write(`${message}\n`)
  process.exit(2)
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
  const paths = (values.path ?? ['.']).map(path => {
    const rel = relative(root, resolve(root, path))
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))
      fail(`--path ${path} is not under ${root}`)
    if (!statSync(resolve(root, path), { throwIfNoEntry: false })?.isDirectory())
      fail(`--path ${path} is not a directory`)
    return rel || '.'
  })
  const keys = await flagKeys(values.flags!)
  const found = await findReferences(root, keys, paths)
  const unused = keys.filter(key => found[key]!.length === 0).length
  if (values.json) {
    const report = { root, generatedAt: new Date().toISOString(), references: found }
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } else {
    for (const key of keys) {
      const list = found[key]!
      if (list.length === 0) {
        process.stdout.write(`${key}  not used in code\n`)
      } else {
        process.stdout.write(`${key}  ${list.length} reference${list.length === 1 ? '' : 's'}\n`)
        for (const r of list) process.stdout.write(`    ${r.file}:${r.line}  ${r.text}\n`)
      }
    }
  }
  if (values.check && unused > 0) process.exit(1)
}

async function auditVerify(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: { api: { type: 'string' }, env: { type: 'string' }, token: { type: 'string' } },
  })
  if (!values.api || !values.env) fail('audit-verify needs --api <url> and --env <name>')
  const response = await fetch(
    `${values.api!.replace(/\/$/, '')}/environments/${values.env}/audit/verify`,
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
}

/** The Collector config (YAML) of the flags of `collector-config`, for a ClickHouse endpoint. */
function collectorYamlOf(values: CollectorFlags, endpoint: string): string {
  const number = (name: string, text: string | undefined): number | undefined => {
    if (text === undefined) return undefined
    const n = Number(text)
    if (!Number.isFinite(n) || n < 0) fail(`--${name} must be a number of 0 or more`)
    return n
  }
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
  const keepPercent = number('keep-percent', values['keep-percent'])
  const slowMs = number('slow-ms', values['slow-ms'])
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
      sampling: {
        ...(keepPercent === undefined ? {} : { keepPercent }),
        ...(slowMs === undefined ? {} : { slowMs }),
      },
      ...(values.cors ? { otlp: { corsOrigins: values.cors } } : {}),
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

async function migrateCommand(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      url: { type: 'string' },
      sql: { type: 'boolean' },
      database: { type: 'string', default: 'benchdog' },
      'traces-days': { type: 'string' },
      'logs-days': { type: 'string' },
      'events-days': { type: 'string' },
      'rejects-days': { type: 'string' },
      'replays-days': { type: 'string' },
    },
  })
  if (!values.url && !values.sql) fail('migrate needs --url <url> or --sql')
  const days = (text: string | undefined) => (text === undefined ? undefined : Number(text))
  const retention = Object.fromEntries(
    Object.entries({
      tracesDays: days(values['traces-days']),
      logsDays: days(values['logs-days']),
      eventsDays: days(values['events-days']),
      rejectsDays: days(values['rejects-days']),
      replaysDays: days(values['replays-days']),
    }).filter(([, n]) => n !== undefined),
  )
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
      ...(values.prefix ? { prefix: values.prefix } : {}),
      ...(values.token ? { token: values.token } : {}),
      ...(values.reason ? { reason: values.reason } : {}),
    })
    process.stdout.write(`Uploaded ${files.length} source maps for ${values.release}.\n`)
  } catch (e) {
    fail((e as Error).message)
  }
}

async function releases(argv: string[]) {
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
  const pathMaps = (values['path-map'] ?? []).map(text => {
    const map = parsePathMap(text)
    return map ?? fail(`--path-map ${text} must be <from>=<to>`)
  })
  try {
    const line = await setReleaseCode({
      api: values.api!,
      environment: values.env!,
      release: release!,
      service: values.service!,
      pathMaps,
      reason: values.reason!,
      ...(values.repo ? { repositoryUrl: values.repo } : {}),
      ...(values.commit ? { commit: values.commit } : {}),
      ...(values.token ? { token: values.token } : {}),
    })
    process.stdout.write(`${line}\n`)
  } catch (e) {
    fail((e as Error).message)
  }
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
  const days = Number(values.days)
  if (![1, 7, 14].includes(days)) fail('--days must be 1, 7 or 14')
  const result = await codeTelemetry({
    api: values.api!,
    environment: values.env!,
    target: target!,
    days,
    json: Boolean(values.json),
    ...(values.token ? { token: values.token } : {}),
  })
  if (result.code === 2) fail(result.output.trim())
  process.stdout.write(result.output)
  if (result.code) process.exit(result.code)
}

const [command, ...rest] = process.argv.slice(2)
if (command === 'refs') await refs(rest)
else if (command === 'audit-verify') await auditVerify(rest)
else if (command === 'collector-config') collectorConfigCommand(rest)
else if (command === 'deploy') deploy(rest)
else if (command === 'migrate') await migrateCommand(rest)
else if (command === 'events') events(rest)
else if (command === 'sourcemaps') await sourcemaps(rest)
else if (command === 'releases') await releases(rest)
else if (command === 'code') await code(rest)
else process.stdout.write(HELP)
