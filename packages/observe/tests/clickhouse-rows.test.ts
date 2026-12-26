import { describe, expect, it } from 'vitest'

import {
  ClickHouseClient,
  ClickHouseObserveConfigStore,
  ClickHouseObserveStore,
} from '../src/index.js'
import type { ObserveConfigChange } from '@benchdog-ts/core'

/** A store on a fake `fetch`. `respond` gives the rows for the SQL text of each request. */
function fake(respond: (sql: string) => unknown[]) {
  const sent: string[] = []
  const fetch = (async (_url: URL, init: RequestInit) => {
    const sql = String(init.body)
    sent.push(sql)
    return new Response(
      respond(sql)
        .map(r => JSON.stringify(r))
        .join('\n'),
    )
  }) as unknown as typeof globalThis.fetch
  const client = new ClickHouseClient({ url: 'http://localhost:8123', fetch })
  return {
    sent,
    store: new ClickHouseObserveStore(client),
    config: new ClickHouseObserveConfigStore(client),
  }
}

const range = { from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z' }
const frames = JSON.stringify([
  { file: 'src/a.ts', line: 7, context: { start: 5, hit: 2, lines: ['a', 'b', 'c'] } },
])

describe('the rows of the ClickHouse store', () => {
  it('joins the span rows and the log rows of each code line', async () => {
    const { store } = fake(sql =>
      sql.includes('FROM bench.otel_traces') || sql.includes('FROM benchdog.otel_traces')
        ? [
            {
              line: '9',
              spans: '4',
              p95: 12.5,
              newest: '100',
              fn: 'older',
              service: 'old',
              traceAt: '90',
              trace: 'trace-a',
              replayAt: '0',
              replay: '',
            },
            {
              line: 7,
              spans: '2',
              p95: 3,
              newest: '300',
              fn: 'seven',
              service: 'web',
              traceAt: '0',
              trace: '',
              replayAt: '250',
              replay: 'replay-a',
            },
          ]
        : [
            {
              line: '9',
              print: '',
              level: 'INFO',
              n: '3',
              frames: '',
              file: '',
              newest: '200',
              fn: 'newer',
              service: 'api',
              traceAt: '150',
              trace: 'trace-b',
              replayAt: '160',
              replay: 'replay-b',
            },
            {
              line: '9',
              print: '',
              level: 'INFO',
              n: '2',
              frames: '',
              file: '',
              newest: '50',
              fn: 'x',
              service: 'x',
              traceAt: '10',
              trace: 'trace-c',
              replayAt: '0',
              replay: '',
            },
            {
              line: '7',
              print: 'fp-1',
              level: '',
              n: '2',
              frames,
              file: 'src/a.ts',
              newest: '260',
              fn: 'seven',
              service: 'web',
              traceAt: '0',
              trace: '',
              replayAt: '0',
              replay: '',
            },
            {
              line: '7',
              print: 'fp-2',
              level: '',
              n: '5',
              frames: '[]',
              file: 'src/a.ts',
              newest: '250',
              fn: 'seven',
              service: 'web',
              traceAt: '0',
              trace: '',
              replayAt: '0',
              replay: '',
            },
            {
              line: '7',
              print: 'fp-3',
              level: '',
              n: '5',
              frames: '[]',
              file: 'src/a.ts',
              newest: '100',
              fn: 'seven',
              service: 'web',
              traceAt: '0',
              trace: '',
              replayAt: '0',
              replay: '',
            },
            {
              line: '12',
              print: '',
              level: 'WARN',
              n: '1',
              frames: '',
              file: '',
              newest: '10',
              fn: 'twelve',
              service: 'web',
              traceAt: '0',
              trace: '',
              replayAt: '0',
              replay: '',
            },
          ],
    )
    expect(await store.codeLines('prod', { ...range, file: 'src/a.ts' })).toMatchSnapshot()
  })

  it('adds the span rows and the log rows of each code file', async () => {
    const { store } = fake(sql =>
      sql.includes('otel_traces')
        ? [
            { file: 'b.ts', service: 'web', spans: '3' },
            { file: 'a.ts', service: 'web', spans: '1' },
          ]
        : [
            { file: 'b.ts', service: 'web', errors: '1', logs: '4' },
            { file: 'c.ts', service: 'api', errors: '0', logs: '2' },
          ],
    )
    expect(await store.codeFiles('prod', range)).toMatchSnapshot()
  })

  it('gives the experiment units, the issues, and the AI usage', async () => {
    const { store } = fake(sql => {
      if (sql.includes('argMin(LogAttributes[')) {
        return [{ unit: 'u1', variant: 'on', value: '3', pre: 1 }]
      }
      if (sql.includes('uniqExactIf(if(LogAttributes')) {
        return [
          {
            fingerprint: 'fp',
            type: 'TypeError',
            message: 'bad',
            count: '4',
            first: '1000000000',
            last: '2000000000',
            users: '0',
          },
        ]
      }
      if (sql.includes("ResourceAttributes['service.version'] AS release")) {
        return [
          { fingerprint: 'fp', release: '1', first: '1000000000', last: '2000000000' },
          { fingerprint: 'other', release: '2', first: '1', last: '2' },
        ]
      }
      return [
        {
          provider: 'p',
          model: 'm',
          calls: '2',
          errors: '1',
          input: '10',
          output: '20',
          cost: 0.5,
          mean: 1500,
        },
      ]
    })
    const metric = {
      id: 'm',
      event: 'buy',
      aggregate: 'sum' as const,
      property: 'total',
      windowDays: 7,
      direction: 'increase' as const,
    }
    expect(await store.experimentUnits('prod', { ...range, flag: 'f', metric })).toMatchSnapshot()
    expect(await store.issues('prod', range)).toMatchSnapshot()
    expect(await store.aiUsage('prod', range)).toMatchSnapshot()
  })

  it('gives the traces of a search and the facets of a search', async () => {
    const summary = {
      TraceId: 't1',
      start: '1000000000',
      duration: '2500',
      root: 'GET /',
      service: 'web',
      spans: '3',
      errors: '1',
      services: [
        ['web', 'db'],
        [2000000, 500000],
      ],
    }
    const { store } = fake(sql => {
      if (sql.includes('toString(durationNs) AS duration')) return [summary]
      if (sql.includes('AS bucket')) return [{ bucket: 3600, traces: '2', errors: '1' }]
      return [
        {
          n: '4',
          errors: '1',
          services: [['web'], ['4']],
          releases: [['1'], ['2']],
          sample: [1, 2, 3],
          p50: 2,
          p95: 3,
          p99: 3,
        },
      ]
    })
    const query = { ...range, limit: 5 }
    expect(await store.searchTraces('prod', query)).toMatchSnapshot()
    expect(
      await store.traceFacets('prod', { ...query, to: '2026-01-01T03:00:00.000Z' }),
    ).toMatchSnapshot()
    expect(await store.traceFacets('prod', query)).toMatchSnapshot()
    const empty = fake(() => [])
    expect(await empty.store.traceFacets('prod', query)).toMatchSnapshot()
  })

  it('gives the replays, the metadata of a replay, and the alert metrics', async () => {
    const replay = {
      ReplayId: 'r1',
      start: '1000000000',
      end: '2000000000',
      chunks: '2',
      session: 's1',
      user: 'u',
      anonymous: 'a',
      release: '1',
      page: '2',
      entry: '/home',
      agent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15',
      active: '10',
      errors: '1',
      failed: '2',
      rage: '3',
      dead: '4',
      console: '5',
    }
    const { store } = fake(sql => {
      if (sql.includes('uniqExact(ReplayId) AS n')) return [{ n: '9', s: '8' }]
      if (sql.includes('SessionId = {session:String}')) {
        return [{ ReplayId: 'r1', page: '2', entry: '/home' }]
      }
      if (sql.includes('SELECT count() AS n')) return [{ n: '7' }]
      if (sql.includes('AS v')) return [{ v: '4.5' }]
      return [replay]
    })
    expect(await store.replays('prod', range)).toMatchSnapshot()
    expect(await store.replayMeta('prod', 'r1')).toMatchSnapshot()
    expect(await store.alertMetric('prod', range, { kind: 'errors' })).toBe(7)
    expect(await store.alertMetric('prod', range, { kind: 'latency' })).toBe(4.5)
    const none = fake(() => [])
    expect(await none.store.replayMeta('prod', 'r1')).toBeNull()
    expect(await none.store.alertMetric('prod', range, { kind: 'errors' })).toBe(0)
    expect(await none.store.alertMetric('prod', range, { kind: 'vital', name: 'LCP' })).toBeNull()
    const nul = fake(sql => (sql.includes('AS v') ? [{ v: null }] : []))
    expect(await nul.store.alertMetric('prod', range, { kind: 'latency' })).toBeNull()
  })

  it('loads each kind of the config, and writes the next sequence number', async () => {
    const kinds = {
      rules: { redact: [] },
      events: { events: {} },
      experiments: [],
      issues: [{ fingerprint: 'f', state: 'open', at: 'x' }],
      alerts: { rules: [], channels: [], active: { r: ['errors'] } },
      releases: [],
    }
    const { config, sent } = fake(sql =>
      sql.includes('bd_config FINAL')
        ? Object.entries(kinds).map(([Kind, value]) => ({ Kind, Value: JSON.stringify(value) }))
        : sql.includes('max(Seq)')
          ? [{ seq: '4' }]
          : [],
    )
    expect(await config.load('prod')).toMatchSnapshot()
    const entry = await config.write(
      'prod',
      { kind: 'rules', rules: { redact: [{ id: 'k', keys: ['x'], action: 'drop' }] } },
      { actor: { id: 'joe' }, source: 'api' },
    )
    expect(entry.seq).toBe(5)
    expect(sent.at(-1)).toContain('bd_config')
  })

  it('keeps the order of the keys of a code line: the replay id comes first when its row does', async () => {
    const row = (trace: string, traceAt: string, replay: string, replayAt: string) => ({
      line: '3',
      spans: '1',
      p95: 1,
      newest: '10',
      fn: 'f',
      service: 's',
      trace,
      traceAt,
      replay,
      replayAt,
    })
    const { store } = fake(sql =>
      sql.includes('otel_traces') ? [row('', '0', 'rp', '5'), row('tr', '6', '', '0')] : [],
    )
    const [line] = await store.codeLines('prod', { ...range, file: 'src/a.ts' })
    expect(Object.keys(line!)).toEqual([
      'line',
      'function',
      'service',
      'spans',
      'p95Ms',
      'errors',
      'issues',
      'logs',
      'newestReplayId',
      'newestTraceId',
    ])
  })

  it('writes an alerts row for a kind of change that the config does not know', async () => {
    // The old code gave each kind that is not typed to `alerts`, also a name of Object.prototype.
    for (const kind of ['bogus', 'constructor', 'toString', '__proto__']) {
      const { config, sent } = fake(sql => (sql.includes('max(Seq)') ? [{ seq: '1' }] : []))
      const change = JSON.parse(`{"kind":"${kind}"}`) as ObserveConfigChange
      await config.write('prod', change, { actor: { id: 'joe' }, source: 'api' })
      const insert = sent.at(-1) ?? ''
      expect(insert).toContain('bd_config FORMAT')
      expect(insert).toContain('"Kind":"alerts"')
    }
  })
})
