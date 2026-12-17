import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ConsentEntry,
  ExperimentQuery,
  Metric,
  ObserveConfigChange,
  TraceQuery,
} from '@benchdog-ts/core'
import type { AuditInput } from '@benchdog-ts/core'

import {
  ClickHouseClient,
  ClickHouseObserveConfigStore,
  ClickHouseObserveStore,
} from '../src/index.js'

/** One request that the store sent: the parameters, and the SQL text. */
interface Call {
  params: Record<string, string>
  sql: string
}

/** A store on a fake `fetch`: it records each request and answers with `respond(sql)`. */
function fake(respond: (sql: string) => unknown[] = () => []) {
  const calls: Call[] = []
  const fetch = (async (url: URL, init: RequestInit) => {
    const sql = String(init.body)
    calls.push({ params: Object.fromEntries(url.searchParams), sql })
    const rows = respond(sql)
    return new Response(rows.map(r => JSON.stringify(r)).join('\n'))
  }) as unknown as typeof globalThis.fetch
  const client = new ClickHouseClient({ url: 'http://localhost:8123', database: 'bench', fetch })
  return {
    calls,
    client,
    store: new ClickHouseObserveStore(client),
    config: new ClickHouseObserveConfigStore(client),
  }
}

const range = { from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z' }

describe('the SQL that the ClickHouse store sends', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-04T05:06:07.000Z'))
  })
  afterEach(() => vi.useRealTimers())

  it('sends the event, the exposure and the reject queries', async () => {
    const { store, calls } = fake()
    await store.eventCounts('prod', { ...range, interval: 'hour' })
    await store.eventCounts('prod', { ...range, interval: 'day', name: 'checkout' })
    await store.eventUsers('prod', range)
    await store.exposureCounts('prod', range)
    await store.rejectCounts('prod', range)
    expect(calls).toMatchSnapshot()
  })

  it('sends the trace and the log queries', async () => {
    const { store, calls } = fake()
    await store.trace('prod', 'abc')
    await store.logs('prod', { ...range, limit: 5 })
    await store.logs('prod', {
      ...range,
      limit: 7,
      q: 'boom',
      traceId: 't',
      spanId: 's',
      codeFile: 'src/a.ts',
      codeLine: 12,
    })
    expect(calls).toMatchSnapshot()
  })

  it('sends the code queries', async () => {
    const { store, calls } = fake()
    await store.codeFiles('prod', range)
    await store.codeFiles('prod', {
      ...range,
      release: '1.0',
      service: 'web',
      file: 'src/a.ts',
    })
    await store.codeLines('prod', { ...range, file: 'src/a.ts' })
    await store.codeLines('prod', { ...range, file: 'a.ts', release: '2', service: 'api' })
    expect(calls).toMatchSnapshot()
  })

  const traceQueries: TraceQuery[] = [
    { ...range, limit: 10 },
    {
      ...range,
      limit: 20,
      service: 'web',
      name: 'GET',
      errors: true,
      minDurationNs: 5,
      release: '1.0',
      maxDurationNs: 99.7,
    },
    { ...range, limit: 3, maxDurationNs: 1000 },
    { ...range, limit: 3, errors: false, minDurationNs: 0 },
  ]

  it('sends the trace search queries', async () => {
    const { store, calls } = fake()
    for (const query of traceQueries) await store.searchTraces('prod', query)
    expect(calls).toMatchSnapshot()
  })

  it('sends the trace facet queries', async () => {
    const { store, calls } = fake()
    for (const query of traceQueries) await store.traceFacets('prod', query)
    await store.traceFacets('prod', { ...range, limit: 1, to: '2026-01-01T03:00:00.000Z' })
    expect(calls).toMatchSnapshot()
  })

  it('sends the privacy queries', async () => {
    const { store, calls } = fake()
    const consent: ConsentEntry = {
      environment: 'prod',
      at: '2026-01-01T10:00:00.000Z',
      subject: 'u1',
      actor: 'a1',
      anonymousId: 'z1',
      choice: { analytics: true },
      gpc: true,
      version: '1',
    }
    await store.recordConsent(consent)
    await store.recordConsent({ ...consent, actor: null, anonymousId: null, choice: null })
    await store.alias({
      environment: 'prod',
      at: '2026-01-01T10:00:00.000Z',
      anonymousId: 'z1',
      actor: 'a1',
    })
    await store.exportSubject('prod', "o'brien")
    await store.deleteSubject('prod', 'u1')
    expect(calls).toMatchSnapshot()
  })

  it('sends the experiment queries', async () => {
    const { store, calls } = fake()
    const base = { ...range, flag: 'new-ui' }
    const metric = (m: Partial<Metric>): Metric => ({
      id: 'm',
      event: 'buy',
      aggregate: 'count',
      windowDays: 7,
      direction: 'increase',
      ...m,
    })
    const metrics: ExperimentQuery['metric'][] = [
      metric({}),
      metric({ aggregate: 'conversion', windowDays: 3 }),
      metric({ aggregate: 'sum', property: 'total', windowDays: 14 }),
      metric({ aggregate: 'sum', windowDays: 1 }),
    ]
    for (const metric of metrics) await store.experimentUnits('prod', { ...base, metric })
    expect(calls).toMatchSnapshot()
  })

  it('sends the issue queries', async () => {
    const { store, calls } = fake()
    await store.issues('prod', range)
    await store.issueHours('prod', range)
    await store.issueBrowsers('prod', { ...range, fingerprint: 'fp' })
    await store.issueEvents('prod', { ...range, fingerprint: 'fp', limit: 4 })
    expect(calls).toMatchSnapshot()
  })

  it('sends the AI, replay and alert queries', async () => {
    const { store, calls } = fake()
    await store.aiUsage('prod', range)
    await store.replays('prod', range)
    await store.replays('prod', {
      ...range,
      q: 'abc',
      signals: ['error', 'failed', 'rage', 'dead'],
      minDurationMs: 2000,
    })
    await store.replays('prod', { ...range, minDurationMs: 0, signals: [] })
    await store.replayMeta('prod', 'r1')
    await store.replayErrors('prod', { ...range, replayId: 'r1' })
    await store.replayTraces('prod', { ...range, replayId: 'r1' })
    await store.replayChunks('prod', 'r1')
    await store.alertMetric('prod', range, { kind: 'errors' })
    await store.alertMetric('prod', range, { kind: 'vital', name: 'LCP' })
    await store.alertMetric('prod', range, { kind: 'latency' })
    await store.alertMetric('prod', range, { kind: 'latency', span: 'GET /' })
    expect(calls).toMatchSnapshot()
  })

  it('sends the source map queries', async () => {
    const { store, calls } = fake()
    await store.putSourceMap('prod', {
      release: '1',
      file: 'a.js',
      map: '{}',
      uploadedAt: '2026-01-01T00:00:00.000Z',
    })
    await store.sourceMaps('prod', '1')
    await store.sourceMapReleases('prod')
    expect(calls).toMatchSnapshot()
  })

  const changes: ObserveConfigChange[] = [
    { kind: 'rules', rules: { redact: [] } },
    { kind: 'events', events: { events: {} } },
    {
      kind: 'experiment',
      experiment: {
        key: 'e1',
        flag: 'f',
        control: 'off',
        treatments: ['on'],
        primary: {
          id: 'm',
          event: 'buy',
          aggregate: 'count',
          windowDays: 7,
          direction: 'increase',
        },
        guardrails: [],
        minimumEffect: 0.1,
        status: 'draft',
      },
    },
    {
      kind: 'issue',
      issue: { fingerprint: 'fp', state: 'resolved', at: '2026-01-01T00:00:00.000Z' },
    },
    {
      kind: 'release',
      release: {
        release: '1',
        service: 'web',
        pathMaps: [],
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    },
    {
      kind: 'alertRule',
      rule: {
        id: 'r1',
        name: 'Errors',
        conditions: [{ kind: 'issue.new' }],
        windowMinutes: 5,
        channels: [],
        enabled: true,
      },
    },
    { kind: 'alertChannel', channel: { id: 'c1', name: 'Mail', kind: 'email', target: 'a@b.c' } },
    { kind: 'alertState', rule: 'r1', active: ['errors'], fired: ['errors'] },
    { kind: 'sourceMap', release: '1', file: 'a.js' },
    { kind: 'subjectDeleted', subject: 'u1' },
    { kind: 'subjectExported', subject: 'u1' },
  ]

  it('writes each change of the config, and the audit entry', async () => {
    const { config, calls } = fake()
    const audit: AuditInput = { actor: { id: 'joe' }, source: 'api' }
    for (const change of changes) await config.write('prod', change, audit)
    await config.load('prod')
    await config.auditLog('prod')
    expect(calls).toMatchSnapshot()
  })
})
