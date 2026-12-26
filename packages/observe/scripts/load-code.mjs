// The load test of the Code page (NFR-5 of the code links PRD). It fills a ClickHouse database
// with N spans and N / 10 log records over 7 days, and measures the code queries of one file
// over 10 runs. It is not part of the gate.
//
//   pnpm --filter @benchdog-ts/observe build
//   pnpm --filter @benchdog-ts/observe load:code [spans] [--keep]
//
// BENCHDOG_TEST_CLICKHOUSE_URL is the ClickHouse to use (default: the compose stack). The data
// goes to the database `bd_load_code`. ClickHouse makes the rows (`INSERT ... SELECT`), so the
// script sends no data. `--keep` keeps the data of an earlier run with the same N.
import { performance } from 'node:perf_hooks'

import { ClickHouseClient, ClickHouseObserveStore, migrate } from '../dist/index.js'

const args = process.argv.slice(2)
const spans = Number(args.find(a => /^\d+$/.test(a)) ?? 50_000_000)
const keep = args.includes('--keep')
const url = process.env.BENCHDOG_TEST_CLICKHOUSE_URL ?? 'http://benchdog:benchdog@127.0.0.1:8123'
const client = new ClickHouseClient({ url, database: 'bd_load_code' })
const store = new ClickHouseObserveStore(client)
const db = client.database

const FILES = 5_000
const SERVICES = 20
const DAY_MS = 86_400_000
const BATCH = 5_000_000
const now = Date.now()
const from = new Date(now - 7 * DAY_MS).toISOString()
const to = new Date(now).toISOString()

// A file of the load: `app/services/s<k>/file_<n>.rb` in the service of `n`. File 42 is the file
// of the measure.
const file = n =>
  `concat('app/services/s', toString(${n} % ${SERVICES}), '/file_', toString(${n}), '.rb')`
const service = n => `concat('load-', toString(${n} % ${SERVICES}))`
const resource = n =>
  `map('service.name', ${service(n)}, 'deployment.environment.name', 'load', 'service.version', concat('1.', toString(${n} % 7)))`
// 7 days before now, in nanoseconds, spread by the row number.
const time = `fromUnixTimestamp64Nano(toInt64(${now - 7 * DAY_MS}) * 1000000 + toInt64(cityHash64(number) % ${7 * DAY_MS * 1_000_000}))`

const count = async table =>
  Number((await client.query(`SELECT count() AS n FROM ${db}.${table}`))[0]?.n ?? 0)

const seconds = ms => (ms / 1000).toFixed(1)

/** Builds the indexes of the code columns for the data of an earlier run. */
async function buildIndexes() {
  // The data stays. A new schema file can add an index: build it for the old parts.
  await migrate(client)
  for (const table of ['otel_traces', 'otel_logs']) {
    const indexes = await client.query(
      `SELECT name FROM system.data_skipping_indices
       WHERE database = {db:String} AND table = {table:String} AND name LIKE 'idx_code%'`,
      { db, table },
    )
    for (const { name } of indexes) {
      await client.exec(
        `ALTER TABLE ${db}.${table} MATERIALIZE INDEX ${name} SETTINGS mutations_sync = 2`,
      )
    }
  }
}

async function fillSpans(started) {
  for (let offset = 0; offset < spans; offset += BATCH) {
    const size = Math.min(BATCH, spans - offset)
    // One span in 4 has no code origin. 2 % of the spans are errors.
    await client.exec(
      `INSERT INTO ${db}.otel_traces
         (Timestamp, TraceId, SpanId, ParentSpanId, SpanName, SpanKind, ServiceName,
          ResourceAttributes, SpanAttributes, Duration, StatusCode)
       SELECT ${time}, hex(cityHash64(intDiv(number, 8))) || hex(cityHash64(intDiv(number, 8), 1)),
              hex(cityHash64(number, 2)), '', concat('op ', toString(number % 50)), 'Internal',
              ${service('f')}, ${resource('f')},
              if(number % 4 = 0, map('http.route', '/x'),
                 map('code.file.path', ${file('f')}, 'code.line.number', toString(1 + number % 200),
                     'code.function.name', concat('Service#m', toString(number % 200)))),
              1000000 + cityHash64(number, 3) % 900000000, if(number % 50 = 0, 'Error', 'Unset')
       FROM (SELECT number, cityHash64(number, 4) % ${FILES} AS f FROM numbers(${offset}, ${size}))`,
    )
    console.log(`spans: ${offset + size} of ${spans} (${seconds(Date.now() - started)} s)`)
  }
}

async function fillLogs(started) {
  const logs = Math.floor(spans / 10)
  for (let offset = 0; offset < logs; offset += BATCH) {
    const size = Math.min(BATCH, logs - offset)
    // One log record in 5 is an error record with a frame list and no code.* attributes.
    await client.exec(
      `INSERT INTO ${db}.otel_logs
         (Timestamp, TraceId, SpanId, SeverityText, SeverityNumber, ServiceName, Body,
          ResourceAttributes, LogAttributes)
       SELECT ${time}, hex(cityHash64(number)), hex(cityHash64(number, 2)),
              if(number % 5 = 0, 'ERROR', 'INFO'), if(number % 5 = 0, 17, 9), ${service('f')},
              'A log record', ${resource('f')},
              if(number % 5 = 0,
                 map('benchdog.fingerprint', hex(cityHash64(f)), 'exception.type', 'LoadError',
                     'benchdog.frames', concat('[{"function":"call","file":"/gems/x.rb","line":9,"inApp":false},{"function":"m","file":"', ${file('f')}, '","line":', toString(1 + number % 200), ',"inApp":true,"context":{"start":1,"hit":2,"lines":["a","b","c"]}}]')),
                 map('code.file.path', ${file('f')}, 'code.line.number', toString(1 + number % 200)))
       FROM (SELECT number, cityHash64(number, 4) % ${FILES} AS f FROM numbers(${offset}, ${size}))`,
    )
    console.log(`logs: ${offset + size} of ${logs} (${seconds(Date.now() - started)} s)`)
  }
}

async function fill() {
  if (keep && (await count('otel_traces')) === spans) return buildIndexes()
  await client.exec(`DROP DATABASE IF EXISTS ${db}`)
  await migrate(client)
  const started = Date.now()
  await fillSpans(started)
  await fillLogs(started)
  await client.exec(`OPTIMIZE TABLE ${db}.otel_traces FINAL`)
  await client.exec(`OPTIMIZE TABLE ${db}.otel_logs FINAL`)
  console.log(`filled in ${seconds(Date.now() - started)} s`)
}

/** The times of 10 runs of a query in ms, and their nearest-rank p50 and p95. */
async function measure(name, run) {
  await run()
  const times = []
  for (let i = 0; i < 10; i++) {
    const start = performance.now()
    await run()
    times.push(performance.now() - start)
  }
  const sorted = [...times].sort((a, b) => a - b)
  const rank = q => sorted[Math.max(Math.ceil(q * sorted.length), 1) - 1]
  console.log(
    `${name}: p50 ${rank(0.5).toFixed(0)} ms, p95 ${rank(0.95).toFixed(0)} ms (${times.map(t => t.toFixed(0)).join(', ')})`,
  )
}

await fill()
const sizes = await client.query(
  `SELECT table, sum(rows) AS rows, formatReadableSize(sum(data_compressed_bytes)) AS size
   FROM system.parts WHERE database = {db:String} AND active GROUP BY table ORDER BY table`,
  { db },
)
for (const s of sizes) console.log(`${s.table}: ${s.rows} rows, ${s.size} compressed`)
const one = 'app/services/s2/file_42.rb'
await measure(`codeLines ${one}`, () => store.codeLines('load', { from, to, file: one }))
await measure('codeLines services/s2/file_42.rb (suffix)', () =>
  store.codeLines('load', { from, to, file: 'services/s2/file_42.rb' }),
)
await measure('codeFiles (all files)', () => store.codeFiles('load', { from, to }))
const lines = await store.codeLines('load', { from, to, file: one })
console.log(
  `${one}: ${lines.length} lines, ${lines.reduce((n, l) => n + l.spans, 0)} spans, ${lines.reduce((n, l) => n + l.errors, 0)} errors`,
)
