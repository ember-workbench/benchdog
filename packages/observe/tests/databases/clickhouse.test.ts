import '@harnessed-ts/should/register'

import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'
import { afterAll, describe, it } from 'vitest'

import {
  ClickHouseClient,
  ClickHouseObserveConfigStore,
  ClickHouseObserveStore,
  migrate,
} from '../../src/index.js'
import type { Retention } from '../../src/index.js'
import { observeStoreContract } from '../contract.js'

const url = process.env.BENCHDOG_TEST_CLICKHOUSE_URL
const otlp = process.env.BENCHDOG_TEST_OTLP_URL
if (!url || !otlp) {
  throw new Error(
    'Set BENCHDOG_TEST_CLICKHOUSE_URL and BENCHDOG_TEST_OTLP_URL to run these tests (CONTRIBUTING.md, "Observe").',
  )
}

/** The schema in one ClickHouse database, as a harness. */
class ClickHouseSchemaHarness extends ComponentHarness {
  static create(database: string): ClickHouseSchemaHarness {
    const harness = new ClickHouseSchemaHarness({ driver: 'none' })
    harness.client = new ClickHouseClient({ url: url!, database })
    return harness
  }

  client!: ClickHouseClient

  async migrate(retention?: Retention): Promise<string> {
    await migrate(this.client, retention)
    return 'ok'
  }

  async tables(): Promise<string[]> {
    const rows = await this.client.query<{ name: string }>(
      'SELECT name FROM system.tables WHERE database = {db:String} ORDER BY name',
      { db: this.client.database },
    )
    return rows.map(r => r.name)
  }

  /** The skip indexes of a table, as `<name> <type>`. */
  async indexes(table: string): Promise<string[]> {
    const rows = await this.client.query<{ name: string; type: string }>(
      `SELECT name, type FROM system.data_skipping_indices
       WHERE database = {db:String} AND table = {table:String} ORDER BY name`,
      { db: this.client.database, table },
    )
    return rows.map(r => `${r.name} ${r.type}`)
  }

  /** The TTL clause of a table. */
  async ttl(table: string): Promise<string> {
    const [row] = await this.client.query<{ statement: string }>(
      `SHOW CREATE TABLE ${this.client.database}.${table}`,
    )
    return /TTL (.*)\n/.exec(row?.statement ?? '')?.[1] ?? ''
  }

  /**
   * Inserts one row for each attribute map in a table, and gives the code columns of each row as
   * `<CodeFile> <CodeLine> <CodeFunction>` (`-` for empty), in the order of the maps.
   */
  async codeColumns(
    table: string,
    column: string,
    attributes: Record<string, string>[],
  ): Promise<string[]> {
    const db = this.client.database
    await this.client.exec(`TRUNCATE TABLE ${db}.${table}`)
    // The rows are new: ClickHouse removes a row that is older than the retention of its table.
    const now = Date.now()
    const at = (i: number) => new Date(now + i * 1000).toISOString().slice(0, 19).replace('T', ' ')
    await this.client.insert(
      table,
      attributes.map((map, i) => ({
        Timestamp: at(i),
        ServiceName: 'shop',
        [column]: map,
      })),
    )
    const rows = await this.client.query<{
      CodeFile: string
      CodeLine: number
      CodeFunction: string
    }>(`SELECT CodeFile, CodeLine, CodeFunction FROM ${db}.${table} ORDER BY Timestamp`)
    return rows.map(r => `${r.CodeFile || '-'} ${r.CodeLine} ${r.CodeFunction || '-'}`)
  }

  /** Writes the rules and then the events file, and gives the config and the audit log. */
  async configRoundTrip() {
    const config = new ClickHouseObserveConfigStore(this.client)
    const audit = { actor: { id: 'alice' }, source: 'dashboard' as const, reason: 'test' }
    await config.write('production', { kind: 'rules', rules: { unmask: ['#a'] } }, audit)
    await config.write('production', { kind: 'rules', rules: { unmask: ['#b'] } }, audit)
    await config.write('production', { kind: 'events', events: { events: { e: {} } } }, audit)
    const issue = { fingerprint: 'f1', state: 'resolved' as const, at: '2026-12-03T00:00:00.000Z' }
    await config.write('production', { kind: 'issue', issue }, audit)
    await config.write('production', { kind: 'sourceMap', release: '1.1', file: 'app.js' }, audit)
    return {
      production: await config.load('production'),
      development: await config.load('development'),
      audit: (await config.auditLog('production')).map(
        e => `${e.seq} ${e.action} ${JSON.stringify(e.after)}`,
      ),
    }
  }

  async drop(): Promise<void> {
    await this.client.exec(`DROP DATABASE IF EXISTS ${this.client.database}`)
  }
}
Harness({ host: testId('benchdog-clickhouse-schema') as Selector })(
  ClickHouseSchemaHarness as abstract new (
    env: EnvConfig,
    parentScope?: readonly Selector[],
  ) => unknown,
  undefined as never,
)

describe('migrate', () => {
  const schema = ClickHouseSchemaHarness.create(`bd_migrate_${Date.now().toString(36)}`)
  afterAll(() => schema.drop())

  it('creates the tables, and can run again', async () => {
    await schema.migrate().should.equal('ok')
    await schema.migrate().should.equal('ok')
    await schema
      .tables()
      .should.eql([
        'bd_aliases',
        'bd_config',
        'bd_config_audit',
        'bd_consent_log',
        'bd_event_rejects',
        'bd_events',
        'bd_replays',
        'bd_sourcemaps',
        'otel_logs',
        'otel_traces',
        'otel_traces_trace_id_ts',
        'otel_traces_trace_id_ts_mv',
      ])
  })

  it('replaces the token bloom filter of the log body with a text index (schema 008)', async () => {
    await schema.migrate().should.equal('ok')
    await schema.indexes('otel_logs').should.include('idx_body_text text')
    await schema.indexes('otel_logs').should.not.include('idx_lower_body tokenbf_v1')
  })

  it('computes the code columns of spans and log records (schema 007)', async () => {
    const frames = JSON.stringify([
      { function: 'call', file: '/gems/stripe/x.rb', line: 9, inApp: false },
      { function: 'PaymentService#charge', file: 'app/p.rb', line: 27, inApp: true },
    ])
    await schema
      .codeColumns('otel_traces', 'SpanAttributes', [
        { 'code.file.path': 'app/a.rb', 'code.line.number': '12', 'code.function.name': 'a' },
        { 'code.filepath': 'app/b.rb', 'code.lineno': '7', 'code.function': 'b' },
        { 'code.file.path': 'app/c.rb', 'code.line.number': 'x' },
        { 'benchdog.frames': frames },
      ])
      .should.eql(['app/a.rb 12 a', 'app/b.rb 7 b', 'app/c.rb 0 -', '- 0 -'])
    await schema
      .codeColumns('otel_logs', 'LogAttributes', [
        { 'code.file.path': 'app/a.rb', 'code.line.number': '12', 'benchdog.frames': frames },
        { 'code.filepath': 'app/b.rb', 'code.lineno': '7', 'code.function': 'b' },
        { 'benchdog.frames': frames },
        { 'benchdog.frames': 'not json' },
      ])
      .should.eql(['app/a.rb 12 -', 'app/b.rb 7 b', 'app/p.rb 27 PaymentService#charge', '- 0 -'])
  })

  it('keeps the Observe config of each environment, with an audit log', async () => {
    await schema.configRoundTrip().should.eql({
      production: {
        rules: { unmask: ['#b'] },
        events: { events: { e: {} } },
        experiments: [],
        issues: [{ fingerprint: 'f1', state: 'resolved', at: '2026-12-03T00:00:00.000Z' }],
        alerts: { rules: [], channels: [], active: {} },
        releases: [],
      },
      development: {
        rules: {},
        events: null,
        experiments: [],
        issues: [],
        alerts: { rules: [], channels: [], active: {} },
        releases: [],
      },
      audit: [
        '1 observe.rules {"unmask":["#a"]}',
        '2 observe.rules {"unmask":["#b"]}',
        '3 observe.events {"events":{"e":{}}}',
        '4 observe.issue {"fingerprint":"f1","state":"resolved","at":"2026-12-03T00:00:00.000Z"}',
        '5 observe.sourcemap {"release":"1.1","file":"app.js"}',
      ],
    })
  })

  it('has the default TTL of each table, and changes it', async () => {
    await schema.ttl('otel_traces').should.equal('toDateTime(Timestamp) + toIntervalDay(14)')
    await schema.ttl('bd_events').should.equal('toDateTime(Timestamp) + toIntervalDay(395)')
    await schema.ttl('bd_replays').should.equal('toDateTime(Timestamp) + toIntervalDay(30)')
    await schema.migrate({ tracesDays: 7, eventsDays: 30 }).should.equal('ok')
    await schema.ttl('otel_traces').should.equal('toDateTime(Timestamp) + toIntervalDay(7)')
    await schema.ttl('otel_traces_trace_id_ts').should.equal('toDateTime(Start) + toIntervalDay(7)')
    await schema.ttl('otel_logs').should.equal('toDateTime(Timestamp) + toIntervalDay(14)')
    await schema.ttl('bd_events').should.equal('toDateTime(Timestamp) + toIntervalDay(30)')
  })
})

// The data goes through the Collector of collector/docker-compose.yml, so this also checks that
// the stock exporter writes the Benchdog schema.
observeStoreContract('ClickHouseObserveStore, through the Collector', async () => {
  const store = new ClickHouseObserveStore({ url, database: 'benchdog' })
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${otlp}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`OTLP ${path}: ${response.status} ${await response.text()}`)
  }
  return {
    store,
    async ingest({ logs, traces }) {
      await post('/v1/logs', logs)
      await post('/v1/traces', traces)
      const environment = logs.resourceLogs[0]!.resource!.attributes!.find(
        a => a.key === 'deployment.environment.name',
      )!.value!.stringValue!
      // The exporter flushes in 5 seconds. Tail sampling decides a trace after 10 seconds.
      // Each trace of the data, with its environment and its number of spans. A trace can have
      // spans of more than one service, so count the spans of all the resources.
      const byTrace = new Map<string, { environment: string; traceId: string; count: number }>()
      for (const r of traces.resourceSpans) {
        const environment = r.resource!.attributes!.find(
          a => a.key === 'deployment.environment.name',
        )!.value!.stringValue!
        for (const span of r.scopeSpans!.flatMap(s => s.spans!)) {
          const trace = byTrace.get(span.traceId) ?? {
            environment,
            traceId: span.traceId,
            count: 0,
          }
          trace.count += 1
          byTrace.set(span.traceId, trace)
        }
      }
      const expected = [...byTrace.values()]
      for (let i = 0; i < 120; i++) {
        const day = new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000)
        const range = { from: day.toISOString(), to: new Date(+day + 86_400_000).toISOString() }
        const [found, logRows, events] = await Promise.all([
          Promise.all(expected.map(t => store.trace(t.environment, t.traceId))),
          store.logs(environment, { ...range, limit: 10 }),
          store.eventCounts(environment, { ...range, interval: 'day' }),
        ])
        const allSpans = found.every((spans, n) => spans.length === expected[n]!.count)
        if (allSpans && logRows.length === 2 && events.length === 2) return
        await new Promise(resolve => setTimeout(resolve, 500))
      }
      throw new Error('The Collector did not write the data in 60 seconds')
    },
  }
})

/**
 * The replay list at scale (NFR-5 of the Replay Inspector PRD): 10,000 replays with 50 chunks
 * each in 7 days, with a body of 2 kB in each chunk. The list reads only the summary columns.
 */
class ReplayScaleHarness extends ComponentHarness {
  static create(database: string): ReplayScaleHarness {
    const harness = new ReplayScaleHarness({ driver: 'none' })
    harness.client = new ClickHouseClient({ url: url!, database })
    harness.store = new ClickHouseObserveStore({ url: url!, database })
    return harness
  }

  client!: ClickHouseClient
  store!: ClickHouseObserveStore

  /** Writes the replays with SQL, not through the Collector: 500,000 chunks. */
  async seed(): Promise<number> {
    await migrate(this.client)
    await this.client.exec(
      `INSERT INTO ${this.client.database}.bd_replays (Timestamp, Body, ResourceAttributes, LogAttributes, EventName)
       SELECT now64(9) - toIntervalSecond(intDiv(number, 50) * 50 + (number % 50) * 5),
              repeat('x', 2048),
              map('deployment.environment.name', 'scale', 'service.version', '2026.12.4'),
              map('benchdog.replay.id', concat('r', toString(intDiv(number, 50))),
                  'benchdog.replay.seq', toString(number % 50),
                  'session.id', concat('s', toString(intDiv(number, 150))),
                  'user.id', concat('user:', toString(intDiv(number, 500))),
                  'benchdog.replay.errors', if(intDiv(number, 50) % 100 = 0 AND number % 50 = 7, '1', '0'),
                  'benchdog.replay.active_ms', '1000'),
              'benchdog.replay'
       FROM numbers(500000)`,
    )
    const [row] = await this.client.query<{ n: string }>(
      `SELECT count() AS n FROM ${this.client.database}.bd_replays`,
    )
    return Number(row?.n ?? 0)
  }

  /** The slowest of 5 runs of the "With errors" list, in ms, after one warm-up run. */
  async slowestWithErrorsMs(): Promise<number> {
    const query = {
      from: new Date(Date.now() - 7 * 86_400_000).toISOString(),
      to: new Date(Date.now() + 1000).toISOString(),
      signals: ['error' as const],
    }
    await this.store.replays('scale', query)
    let slowest = 0
    for (let i = 0; i < 5; i++) {
      const start = performance.now()
      await this.store.replays('scale', query)
      slowest = Math.max(slowest, performance.now() - start)
    }
    return slowest
  }

  /** The number of replays that "With errors" finds, and the total. */
  async withErrors(): Promise<string> {
    const list = await this.store.replays('scale', {
      from: new Date(Date.now() - 7 * 86_400_000).toISOString(),
      to: new Date(Date.now() + 1000).toISOString(),
      signals: ['error'],
    })
    return `${list.replays.length} of ${list.total}`
  }

  /** The columns of bd_replays that the queries of the list read, from the query log. */
  async columnsRead(): Promise<string[]> {
    await this.client.exec('SYSTEM FLUSH LOGS')
    const rows = await this.client.query<{ c: string }>(
      `SELECT DISTINCT arrayJoin(columns) AS c FROM system.query_log
       WHERE type = 'QueryFinish' AND has(databases, {db:String})
         AND query LIKE '%bd_replays%' AND query LIKE '%GROUP BY ReplayId%'
       ORDER BY c`,
      { db: this.client.database },
    )
    return rows.map(r => r.c.replace(`${this.client.database}.bd_replays.`, ''))
  }

  async drop(): Promise<void> {
    await this.client.exec(`DROP DATABASE IF EXISTS ${this.client.database}`)
  }
}
Harness({ host: testId('benchdog-replay-scale') as Selector })(
  ReplayScaleHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)

describe('the replay list at scale (NFR-5)', () => {
  const scale = ReplayScaleHarness.create(`bd_replay_scale_${Date.now().toString(36)}`)
  afterAll(() => scale.drop())

  it('finds the replays with errors in 500 ms or less, and reads no Body', async () => {
    await scale.seed().should.equal(500_000)
    await scale.withErrors().should.equal('100 of 10000')
    await scale.slowestWithErrorsMs().should.be.below(501)
    await scale.columnsRead().should.not.include('Body')
    await scale.columnsRead().should.not.include('LogAttributes')
  }, 120_000)
})

/**
 * The log search at scale: 200,000 log records of one day, and 3 records with the words of the
 * search, the oldest ones. The text index on the body (schema 008) finds their granules. One of
 * the 3 has a Kelvin sign (U+212A) for the K of TOKEN: a search in any letter case finds it.
 */
class LogSearchScaleHarness extends ComponentHarness {
  static create(database: string): LogSearchScaleHarness {
    const harness = new LogSearchScaleHarness({ driver: 'none' })
    harness.client = new ClickHouseClient({ url: url!, database })
    harness.store = new ClickHouseObserveStore({ url: url!, database })
    return harness
  }

  client!: ClickHouseClient
  store!: ClickHouseObserveStore

  /** Writes the log records with SQL, not through the Collector. */
  async seed(): Promise<number> {
    await migrate(this.client)
    await this.client.exec(
      `INSERT INTO ${this.client.database}.otel_logs (Timestamp, SeverityText, ServiceName, Body, ResourceAttributes)
       SELECT now64(9) - toIntervalMillisecond(number * 400),
              'INFO',
              'shop',
              if(number >= 199997,
                 concat('Payment failed for order ', toString(number), ' (Stripe: card_declined, expired ',
                        if(number = 199999, 'TO\u212AEN', 'TOKEN'), ')'),
                 concat('GET /api/orders/', toString(number % 10000), ' status=200 user=u',
                        toString(cityHash64(number) % 100000), ' took ', toString(number % 900), 'ms')),
              map('deployment.environment.name', 'scale')
       FROM numbers(200000)`,
    )
    const [row] = await this.client.query<{ n: string }>(
      `SELECT count() AS n FROM ${this.client.database}.otel_logs`,
    )
    return Number(row?.n ?? 0)
  }

  /** The number of log records that a search of the last day finds. */
  async search(q: string): Promise<number> {
    const logs = await this.store.logs('scale', {
      from: new Date(Date.now() - 86_400_000).toISOString(),
      to: new Date(Date.now() + 1000).toISOString(),
      q,
      limit: 50,
    })
    return logs.length
  }

  /** The rows that the last log search read, from the query log. */
  async rowsRead(): Promise<number> {
    await this.client.exec('SYSTEM FLUSH LOGS')
    const [row] = await this.client.query<{ n: string }>(
      `SELECT read_rows AS n FROM system.query_log
       WHERE type = 'QueryFinish' AND has(databases, {db:String})
         AND query LIKE '%otel_logs%' AND query LIKE '%ORDER BY Timestamp DESC%'
       ORDER BY event_time_microseconds DESC
       LIMIT 1`,
      { db: this.client.database },
    )
    return Number(row?.n ?? 0)
  }

  async drop(): Promise<void> {
    await this.client.exec(`DROP DATABASE IF EXISTS ${this.client.database}`)
  }
}
Harness({ host: testId('benchdog-log-search-scale') as Selector })(
  LogSearchScaleHarness as abstract new (
    env: EnvConfig,
    parentScope?: readonly Selector[],
  ) => unknown,
  undefined as never,
)

describe('the log search at scale', () => {
  const scale = LogSearchScaleHarness.create(`bd_log_scale_${Date.now().toString(36)}`)
  afterAll(() => scale.drop())

  it('reads only the granules with the words of the search', async () => {
    await scale.seed().should.equal(200_000)
    await scale.search('STRIPE: Card_Declined').should.equal(3)
    await scale.rowsRead().should.be.below(25_000)
    await scale.search('expired token').should.equal(3)
    await scale.rowsRead().should.be.below(25_000)
    // 9 words of 4 or more characters: the search keeps the 8 longest as index filters.
    await scale
      .search('Payment failed for order 199997 (Stripe: card_declined, expired TOKEN)')
      .should.equal(1)
    await scale.rowsRead().should.be.below(25_000)
  }, 120_000)
})
