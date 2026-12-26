import { describe, expect, it } from 'vitest'

import {
  ClickHouseClient,
  ClickHouseObserveStore,
  MemoryObserveStore,
  collectorConfig,
} from '../src/index.js'

/** A client whose `fetch` keeps the parameters of each request. */
function client() {
  const params: Record<string, string>[] = []
  const fetch = (async (url: URL) => {
    params.push(Object.fromEntries(url.searchParams))
    return new Response('')
  }) as unknown as typeof globalThis.fetch
  return { params, client: new ClickHouseClient({ url: 'http://localhost:8123', fetch }) }
}

const RANGE = { from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z' }

describe('the parameters of a ClickHouse query', () => {
  // ClickHouse reads a String parameter in the "escaped" format: \n in it is a new line, and a
  // real tab or a backslash at the end is an error.
  it('escapes a backslash, a tab and a new line in a text', async () => {
    const { client: c, params } = client()
    await c.query('SELECT {q:String}', { q: 'C:\\new\tdir\r\n', n: 5, big: 7n })
    expect(params[0]).toEqual({ param_q: 'C:\\\\new\\tdir\\r\\n', param_n: '5', param_big: '7' })
  })

  it('escapes each item of a list one time', async () => {
    const { client: c, params } = client()
    await c.query('SELECT {ids:Array(String)}', { ids: ['a\\b', "it's"] })
    expect(params[0]).toEqual({ param_ids: "['a\\\\b','it\\'s']" })
  })

  it('escapes the search text and the ids of a person in the store', async () => {
    const { client: c, params } = client()
    const store = new ClickHouseObserveStore(c)
    await store.logs('prod', { ...RANGE, q: 'C:\\new', limit: 1 })
    expect(params[0]!['param_q']).toBe('C:\\\\new')
    await store.deleteSubject('prod', 'corp\\ana')
    expect(params[1]!['param_id']).toBe('corp\\\\ana')
    expect(params[2]!['param_ids']).toBe("['corp\\\\ana']")
  })
})

describe('MemoryObserveStore', () => {
  const nanos = `${BigInt(Date.parse(RANGE.from)) * 1_000_000n}`
  const text = (key: string, value: string) => ({ key, value: { stringValue: value } })
  const resource = (service: string) => ({
    attributes: [text('deployment.environment.name', 'prod'), text('service.name', service)],
  })

  it('deletes a person from a store with many records', async () => {
    const store = new MemoryObserveStore()
    const records = Array.from({ length: 400_000 }, (_, i) => ({
      timeUnixNano: nanos,
      eventName: 'a',
      attributes: [text('user.id', `user:${i % 4}`)],
    }))
    store.ingestLogs({
      resourceLogs: [{ resource: resource('s'), scopeLogs: [{ logRecords: records }] }],
    })
    await store.deleteSubject('prod', 'user:0')
    const [count] = await store.eventCounts('prod', { ...RANGE, interval: 'day' })
    expect(count?.count).toBe(300_000)
    expect((await store.exportSubject('prod', 'user:0')).events).toEqual([])
  })

  it('counts a service whose name is a name of Object.prototype', async () => {
    const store = new MemoryObserveStore()
    const span = { spanId: 's', name: 'a', startTimeUnixNano: nanos, endTimeUnixNano: nanos }
    store.ingestTraces({
      resourceSpans: ['constructor', 'shop'].map(service => ({
        resource: resource(service),
        scopeSpans: [{ spans: [{ ...span, traceId: service }] }],
      })),
    })
    const facets = await store.traceFacets('prod', { ...RANGE, limit: 10 })
    expect(Object.entries(facets.services)).toEqual([
      ['constructor', 1],
      ['shop', 1],
    ])
  })
})

describe('the Collector config', () => {
  const clickhouse = { endpoint: 'tcp://${env:HOST}:9000', password: '${env:CLICKHOUSE_PASSWORD}' }
  const rules = (rule: object, salt?: string) =>
    ({ redact: [{ id: 'r', ...rule }], ...(salt ? { salt } : {}) }) as never

  it('escapes a dollar sign of the rules that the Collector expands', () => {
    const salt = 'pa$$word-with-32-bytes-or-more-${x}'
    const config = collectorConfig({
      clickhouse,
      rules: rules({ pattern: 'US\\$[0-9]+$', action: 'hash' }, salt),
    })
    // The Collector reads $$ as one $, and ${x} as a variable.
    expect(config.processors['redaction/benchdog_hash']).toMatchObject({
      hmac_key: 'pa$$$$word-with-32-bytes-or-more-$${x}',
      blocked_values: ['US\\$[0-9]+$'],
    })
    expect(config.exporters['clickhouse']).toMatchObject(clickhouse)
  })

  it('escapes a quote in a key that a rule drops', () => {
    const config = collectorConfig({
      clickhouse,
      rules: rules({ keys: ['a"b'], action: 'drop' }),
    })
    const transform = JSON.stringify(config.processors['transform/benchdog'])
    expect(JSON.parse(transform).log_statements[1].statements[1]).toContain('(?:a\\"b)')
  })
})
