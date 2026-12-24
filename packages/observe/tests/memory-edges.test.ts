import { describe, expect, it } from 'vitest'

import { MemoryObserveStore, otlpJson } from '../src/index.js'
import type { OtlpKeyValue, OtlpValue, OtlpLogRecord, OtlpSpan } from '../src/index.js'

const BASE = Date.parse('2026-01-01T00:00:00.000Z')
const ns = (ms: number) => `${BigInt(BASE + ms) * 1_000_000n}`
const range = { from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z' }
const DAY_MS = 86_400_000

const str = (key: string, value: string): OtlpKeyValue => ({ key, value: { stringValue: value } })
const env = (environment = 'prod') => ({
  attributes: [str('deployment.environment.name', environment), str('service.name', 'shop')],
})

function withLogs(logRecords: OtlpLogRecord[], environment = 'prod') {
  const store = new MemoryObserveStore()
  store.ingestLogs({ resourceLogs: [{ resource: env(environment), scopeLogs: [{ logRecords }] }] })
  return store
}

function withSpans(spans: OtlpSpan[]) {
  const store = new MemoryObserveStore()
  store.ingestTraces({ resourceSpans: [{ resource: env(), scopeSpans: [{ spans }] }] })
  return store
}

const span = (over: Partial<OtlpSpan> = {}): OtlpSpan => ({
  traceId: 't1',
  spanId: 's1',
  name: 'GET /',
  startTimeUnixNano: ns(0),
  endTimeUnixNano: ns(5),
  ...over,
})

describe('the OTLP defaults of the memory store', () => {
  it('gives a span with no kind, status or parent the default values', async () => {
    const [record] = await withSpans([span()]).trace('prod', 't1')
    expect(record).toMatchObject({
      kind: 'Unspecified',
      statusCode: 'Unset',
      statusMessage: '',
      parentSpanId: '',
      serviceName: 'shop',
      durationNs: 5_000_000,
    })
  })

  it('reads the kind, the status and the message of a span', async () => {
    const store = withSpans([
      span({ kind: 3, status: { code: 2, message: 'boom' }, parentSpanId: 'p1' }),
      span({ traceId: 't2', kind: 99, status: { code: 99 } }),
    ])
    expect((await store.trace('prod', 't1'))[0]).toMatchObject({
      kind: 'Client',
      statusCode: 'Error',
      statusMessage: 'boom',
      parentSpanId: 'p1',
    })
    expect((await store.trace('prod', 't2'))[0]).toMatchObject({
      kind: 'Unspecified',
      statusCode: 'Unset',
    })
  })

  it('gives a log record with no fields the default values, and uses the observed time', async () => {
    const store = withLogs([{ observedTimeUnixNano: ns(1000) }])
    const [record] = await store.logs('prod', { ...range, limit: 5 })
    expect(record).toMatchObject({
      timestamp: '2026-01-01T00:00:01.000000000Z',
      traceId: '',
      spanId: '',
      severityText: '',
      severityNumber: 0,
      eventName: '',
      body: '',
      serviceName: 'shop',
    })
  })

  it('reads the fields of a log record', async () => {
    const store = withLogs([
      {
        timeUnixNano: ns(2000),
        observedTimeUnixNano: ns(9000),
        severityText: 'WARN',
        severityNumber: 13,
        traceId: 'tr',
        spanId: 'sp',
        body: { stringValue: 'hello' },
      },
    ])
    const [record] = await store.logs('prod', { ...range, limit: 5 })
    expect(record).toMatchObject({
      timestamp: '2026-01-01T00:00:02.000000000Z',
      severityText: 'WARN',
      severityNumber: 13,
      traceId: 'tr',
      spanId: 'sp',
      body: 'hello',
    })
  })

  it('keeps a record with no environment in the empty environment', async () => {
    const store = new MemoryObserveStore()
    store.ingestLogs({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: ns(0) }] }] }] })
    store.ingestTraces({ resourceSpans: [{ scopeSpans: [{ spans: [span()] }] }] })
    expect(await store.logs('', { ...range, limit: 5 })).toHaveLength(1)
    expect(await store.trace('', 't1')).toHaveLength(1)
  })
})

describe('the experiment units of the memory store', () => {
  const exposure = (ms: number, unit: string, variant: string, environment?: string) => ({
    timeUnixNano: ns(ms),
    eventName: 'feature_flag.evaluation',
    attributes: [
      str('user.id', unit),
      str('feature_flag.key', 'f'),
      str('feature_flag.result.variant', variant),
      ...(environment ? [str('x', environment)] : []),
    ],
  })
  const buy = (ms: number, unit: string, total?: string): OtlpLogRecord => ({
    timeUnixNano: ns(ms),
    eventName: 'buy',
    attributes: [str('user.id', unit), ...(total === undefined ? [] : [str('total', total)])],
  })
  const metric = (aggregate: 'count' | 'sum' | 'conversion', property?: string) => ({
    id: 'm',
    event: 'buy',
    aggregate,
    ...(property ? { property } : {}),
    windowDays: 1,
    direction: 'increase' as const,
  })
  const query = (m: ReturnType<typeof metric>) => ({
    from: range.from,
    to: '2026-01-01T12:00:00.000Z',
    flag: 'f',
    metric: m,
  })

  it('counts an event at the start of the window, and not at its end', async () => {
    const t = 1000
    const store = withLogs([
      exposure(t, 'u1', 'on'),
      buy(t, 'u1'),
      buy(t + DAY_MS - 1, 'u1'),
      buy(t + DAY_MS, 'u1'),
      buy(t - DAY_MS, 'u1'),
      buy(t - DAY_MS - 1, 'u1'),
    ])
    expect(await store.experimentUnits('prod', query(metric('count')))).toEqual([
      { unit: 'u1', variant: 'on', value: 2, pre: 1 },
    ])
  })

  it('does not use an exposure at the end of the range', async () => {
    const end = 12 * 3_600_000
    const store = withLogs([exposure(end, 'u1', 'on'), exposure(end - 1, 'u2', 'off')])
    const units = await store.experimentUnits('prod', query(metric('count')))
    expect(units.map(u => u.unit)).toEqual(['u2'])
  })

  it('keeps the first exposure of a unit', async () => {
    const store = withLogs([exposure(300, 'u1', 'late'), exposure(100, 'u1', 'first')])
    const [unit] = await store.experimentUnits('prod', query(metric('count')))
    expect(unit?.variant).toBe('first')
  })

  it('adds a number property, and counts a property that is not a number as 0', async () => {
    const store = withLogs([
      exposure(0, 'u1', 'on'),
      buy(10, 'u1', '4.5'),
      buy(20, 'u1', 'abc'),
      buy(30, 'u1'),
      buy(40, 'u1', '1'),
    ])
    const [unit] = await store.experimentUnits('prod', query(metric('sum', 'total')))
    expect(unit?.value).toBe(5.5)
  })

  it('gives 1 or 0 for a conversion', async () => {
    const store = withLogs([
      exposure(0, 'u1', 'on'),
      buy(10, 'u1'),
      buy(20, 'u1'),
      exposure(0, 'u2', 'off'),
      buy(-10, 'u3'),
    ])
    expect(await store.experimentUnits('prod', query(metric('conversion')))).toEqual([
      { unit: 'u1', variant: 'on', value: 1, pre: 0 },
      { unit: 'u2', variant: 'off', value: 0, pre: 0 },
    ])
  })

  it('does not count the events of another environment or unit', async () => {
    const store = withLogs([exposure(0, 'u1', 'on'), buy(10, 'u1'), buy(20, 'u2')])
    store.ingestLogs({
      resourceLogs: [{ resource: env('other'), scopeLogs: [{ logRecords: [buy(30, 'u1')] }] }],
    })
    const [unit] = await store.experimentUnits('prod', query(metric('count')))
    expect(unit?.value).toBe(1)
  })
})

describe('the AI usage of the memory store', () => {
  const ai = (attributes: OtlpKeyValue[], over: Partial<OtlpSpan> = {}) =>
    span({ attributes, ...over })

  it('counts the spans with an operation or a request model, and no other span', async () => {
    const store = withSpans([
      ai([str('gen_ai.operation.name', 'chat')], { spanId: 'a' }),
      ai([str('gen_ai.request.model', 'm1')], { spanId: 'b' }),
      ai([str('other', 'x')], { spanId: 'c' }),
    ])
    const usage = await store.aiUsage('prod', range)
    expect(usage.map(u => [u.provider, u.model, u.calls])).toEqual([
      ['', '', 1],
      ['', 'm1', 1],
    ])
  })

  it('names the provider and the model, and sums the calls, tokens and cost', async () => {
    const store = withSpans([
      ai(
        [
          str('gen_ai.system', 'old'),
          str('gen_ai.request.model', 'req'),
          str('gen_ai.response.model', 'resp'),
          str('gen_ai.usage.input_tokens', '10'),
          str('gen_ai.usage.output_tokens', 'x'),
          str('benchdog.gen_ai.cost_usd', '0.5'),
        ],
        { spanId: 'a', status: { code: 2 }, endTimeUnixNano: ns(2) },
      ),
      ai(
        [
          str('gen_ai.provider.name', 'prov'),
          str('gen_ai.system', 'old'),
          str('gen_ai.request.model', 'req'),
          str('gen_ai.response.model', 'resp'),
          str('gen_ai.usage.input_tokens', '5'),
          str('gen_ai.usage.output_tokens', '7'),
        ],
        { spanId: 'b', endTimeUnixNano: ns(4) },
      ),
      ai(
        [
          str('gen_ai.system', 'old'),
          str('gen_ai.request.model', 'req'),
          str('gen_ai.response.model', 'resp'),
          str('gen_ai.usage.input_tokens', '1'),
        ],
        { spanId: 'c', endTimeUnixNano: ns(6) },
      ),
    ])
    expect(await store.aiUsage('prod', range)).toEqual([
      {
        provider: 'old',
        model: 'resp',
        calls: 2,
        errors: 1,
        inputTokens: 11,
        outputTokens: 0,
        costUsd: 0.5,
        meanDurationNs: 4_000_000,
      },
      {
        provider: 'prov',
        model: 'resp',
        calls: 1,
        errors: 0,
        inputTokens: 5,
        outputTokens: 7,
        costUsd: 0,
        meanDurationNs: 4_000_000,
      },
    ])
  })
})

describe('the replay summaries of the memory store', () => {
  const chunk = (ms: number, attributes: Record<string, string>): OtlpLogRecord => ({
    timeUnixNano: ns(ms),
    eventName: 'benchdog.replay',
    attributes: Object.entries({ 'benchdog.replay.id': 'r1', ...attributes }).map(([k, v]) =>
      str(k, v),
    ),
  })
  const SAFARI_AGENT =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'

  it('keeps the first user agent and the first entry URL, and the largest page load', async () => {
    const store = withLogs([
      chunk(10, { 'benchdog.replay.page': '3' }),
      chunk(20, { 'user_agent.original': SAFARI_AGENT, 'benchdog.replay.url': '/a' }),
      chunk(30, {
        'user_agent.original': 'Other',
        'benchdog.replay.url': '/b',
        'benchdog.replay.page': '1',
      }),
    ])
    const { replays } = await store.replays('prod', range)
    expect(replays).toHaveLength(1)
    expect(replays[0]).toMatchObject({
      replayId: 'r1',
      chunks: 3,
      pageLoad: 3,
      entryUrl: '/a',
      userAgent: SAFARI_AGENT,
      start: '2026-01-01T00:00:00.010000000Z',
      end: '2026-01-01T00:00:00.030000000Z',
    })
    expect(replays[0]?.device).not.toBe('')
  })

  it('sums the counts of each chunk', async () => {
    const store = withLogs([
      chunk(10, { 'benchdog.replay.active_ms': '5', 'benchdog.replay.errors': '1' }),
      chunk(20, { 'benchdog.replay.active_ms': '7', 'benchdog.replay.failed_requests': '2' }),
    ])
    const [replay] = (await store.replays('prod', range)).replays
    expect(replay).toMatchObject({ activeMs: 12, errors: 1, failedRequests: 2, rageClicks: 0 })
  })
})

describe('a log record that is wrong in two ways', () => {
  it('gives the error of the attributes before the error of the time', () => {
    const bad = { timeUnixNano: '9'.repeat(30), attributes: 'x' } as unknown as OtlpLogRecord
    expect(() => withLogs([bad])).toThrow(TypeError)
  })
})

describe('otlpJson', () => {
  it('holds a list that is nested as deep as before', () => {
    // Each level uses the same number of stack frames as before the health refactor.
    let value: OtlpValue = { stringValue: 'x' }
    for (let i = 0; i < 2000; i++) value = { kvlistValue: { values: [{ key: 'k', value }] } }
    expect(otlpJson(value)).toBeTypeOf('object')
  })

  it('gives null for no value, and for a value with no field', () => {
    expect(otlpJson(undefined)).toBeNull()
    expect(otlpJson({})).toBeNull()
  })

  it('gives the scalar values', () => {
    expect(otlpJson({ stringValue: '' })).toBe('')
    expect(otlpJson({ boolValue: false })).toBe(false)
    expect(otlpJson({ intValue: '42' })).toBe(42)
    expect(otlpJson({ doubleValue: 0 })).toBe(0)
    expect(otlpJson({ bytesValue: 'AQI=' })).toBe('AQI=')
  })

  it('uses the first field of a value that has more than one', () => {
    expect(otlpJson({ stringValue: 'a', boolValue: true })).toBe('a')
    expect(otlpJson({ boolValue: false, intValue: '1' })).toBe(false)
    expect(otlpJson({ intValue: '1', doubleValue: 2 })).toBe(1)
    expect(otlpJson({ doubleValue: 2, bytesValue: 'AQI=' })).toBe(2)
    expect(otlpJson({ bytesValue: 'AQI=', arrayValue: { values: [{ intValue: 1 }] } })).toBe('AQI=')
  })

  it('gives the lists and the maps, with nested values', () => {
    expect(otlpJson({ arrayValue: {} })).toEqual([])
    expect(otlpJson({ kvlistValue: {} })).toEqual({})
    expect(
      otlpJson({
        kvlistValue: {
          values: [
            {
              key: 'a',
              value: { arrayValue: { values: [{ intValue: 1 }, { stringValue: 'x' }] } },
            },
            { key: 'b' },
          ],
        },
      }),
    ).toEqual({ a: [1, 'x'], b: null })
  })
})
