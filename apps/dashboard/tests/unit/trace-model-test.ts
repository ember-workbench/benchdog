import { module, test } from 'qunit'
import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'
import type { SpanRecord } from '@benchdog-ts/core'

import { demoSpanId, demoTraceSpans } from 'benchdog-dashboard/demo-trace'
import {
  SERVICE_COLORS,
  TraceModel,
  durationText,
  matchSpans,
  serviceColor,
} from 'benchdog-dashboard/trace-model'

/** A trace model as a harness: each result as plain text. */
class TraceModelHarness extends ComponentHarness {
  static create(spans: SpanRecord[] = demoTraceSpans()): TraceModelHarness {
    const h = new TraceModelHarness({ driver: 'none' })
    h.model = new TraceModel(spans)
    return h
  }

  model!: TraceModel

  /** The header facts: `<title> <service> <total> <spans> <services>`. */
  async header(): Promise<string> {
    const m = this.model
    return `${m.title} ${m.titleService} ${durationText(m.totalMs)} ${m.spanCount} spans ${m.services.length} services`
  }

  /** The legend: `<service> <percent>%`, the most exec time first. */
  async legend(): Promise<string[]> {
    return this.model.services.map(s => `${s.service} ${s.percent}%`)
  }

  /** The rows in tree order: `<depth> <name> <service> <start>-<end>`. */
  async rows(): Promise<string[]> {
    return this.model.nodes.map(
      n => `${n.depth} ${n.name} ${n.service} ${Math.round(n.startMs)}-${Math.round(n.endMs)}`,
    )
  }

  async depthCount(): Promise<number> {
    return this.model.depthCount
  }

  async criticalPath(): Promise<string[]> {
    return this.model.nodes
      .filter(n => this.model.critical.has(n.id))
      .map(n => `${n.name} ${n.service}`)
  }

  /** `<self ms> <descendants> <hop from>` of a span of the demo trace. */
  async span(short: string): Promise<string> {
    const n = this.model.node(demoSpanId(short))
    return n
      ? `self ${Math.round(n.selfMs)} below ${n.descendants} hop ${n.hopFrom || '-'}`
      : 'none'
  }

  /** The span list: `<service> <name> <count> <mean> <exec>`, most exec time first. */
  async groups(): Promise<string[]> {
    return this.model.groups.map(
      g => `${g.service} ${g.name} ${g.count} ${Math.round(g.meanMs)} ${Math.round(g.execMs)}`,
    )
  }

  async node(id: string): Promise<string> {
    const n = this.model.node(id)
    return n
      ? `${n.depth} ${n.missingParent} ${Math.round(n.startMs)} skew ${Math.round(n.skewMs)}`
      : 'none'
  }

  /** The names of the spans that a "Find a span" query keeps, in tree order. */
  async matches(query: string): Promise<string[]> {
    const ids = matchSpans(this.model, query)
    return this.model.nodes.filter(n => ids.has(n.id)).map(n => n.name)
  }

  async color(service: string): Promise<string> {
    return serviceColor(service)
  }

  async durations(values: number[]): Promise<string[]> {
    return values.map(durationText)
  }
}

const host: Selector = testId('trace-model')
Harness({ host })(
  TraceModelHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)

const span = (over: Partial<SpanRecord>): SpanRecord => ({
  timestamp: '2026-12-05T19:40:47.112Z',
  traceId: 't',
  spanId: 's',
  parentSpanId: '',
  name: 'x',
  kind: 'Internal',
  serviceName: 'shop-api',
  durationNs: 10_000_000,
  statusCode: 'Unset',
  statusMessage: '',
  attributes: {},
  resource: {},
  ...over,
})

module('Unit | trace model', function () {
  test('the header: the request of the trace, its time and its counts (FR-1)', async function () {
    await TraceModelHarness.create()
      .header()
      .should.equal('POST /orders shop-web 1.05 s 15 spans 6 services')
  })

  test('the legend: the exec time of each service, api.stripe.com first with 63% (FR-1)', async function () {
    await TraceModelHarness.create()
      .legend()
      .should.eql([
        'api.stripe.com 63%',
        'shop-web 9%',
        'shop-worker 8%',
        'shop-api 8%',
        'shop-recs 6%',
        'shop-notify 6%',
      ])
  })

  test('the rows are in tree order, with 7 depths; PaymentService.charge is in row 4 from 135 to 860 ms (FR-2)', async function () {
    const h = TraceModelHarness.create()
    await h.depthCount().should.equal(7)
    await h
      .rows()
      .should.eql([
        '0 click [data-test-place-order] shop-web 0-940',
        '1 POST /orders shop-web 20-900',
        '2 POST /orders shop-api 35-880',
        '3 SELECT products shop-api 40-49',
        '3 GET /recs shop-api 52-130',
        '4 GET /recs shop-recs 56-126',
        '5 redis GET shop-recs 58-61',
        '5 SELECT similar_items shop-recs 64-118',
        '3 PaymentService.charge shop-api 135-860',
        '4 POST /v1/payment_intents api.stripe.com 140-830',
        '3 INSERT audit_log shop-api 862-870',
        '3 PaymentFailedJob send shop-api 872-875',
        '4 PaymentFailedJob process shop-worker 900-1050',
        '5 POST /email shop-worker 960-1030',
        '6 POST /email shop-notify 965-1025',
      ])
  })

  test('the critical path: the longest child at each level (FR-3)', async function () {
    await TraceModelHarness.create()
      .criticalPath()
      .should.eql([
        'click [data-test-place-order] shop-web',
        'POST /orders shop-web',
        'POST /orders shop-api',
        'PaymentService.charge shop-api',
        'POST /v1/payment_intents api.stripe.com',
      ])
  })

  test('self time, descendants and hops (FR-3, FR-5, FR-7)', async function () {
    const h = TraceModelHarness.create()
    await h.span('a9').should.equal('self 35 below 1 hop -')
    await h.span('a5').should.equal('self 8 below 3 hop -')
    await h.span('a3').should.equal('self 22 below 12 hop shop-web')
    await h.span('ad').should.equal('self 80 below 2 hop shop-api')
    await h.span('aa').should.equal('self 690 below 0 hop shop-api')
  })

  test('the span list groups by service and name, most exec time first (FR-4)', async function () {
    await TraceModelHarness.create()
      .groups()
      .should.eql([
        'api.stripe.com POST /v1/payment_intents 1 690 690',
        'shop-worker PaymentFailedJob process 1 150 80',
        'shop-web click [data-test-place-order] 1 940 60',
        'shop-notify POST /email 1 60 60',
        'shop-recs SELECT similar_items 1 54 54',
        'shop-web POST /orders 1 880 35',
        'shop-api PaymentService.charge 1 725 35',
        'shop-api POST /orders 1 845 22',
        'shop-recs GET /recs 1 70 13',
        'shop-worker POST /email 1 70 10',
        'shop-api SELECT products 1 9 9',
        'shop-api GET /recs 1 78 8',
        'shop-api INSERT audit_log 1 8 8',
        'shop-recs redis GET 1 3 3',
        'shop-api PaymentFailedJob send 1 3 3',
      ])
  })

  test('a span with a parent that is not in the trace is at depth 0 (FR-7)', async function () {
    const h = TraceModelHarness.create([
      span({ spanId: 'r', name: 'root', durationNs: 50_000_000 }),
      span({
        spanId: 'm',
        parentSpanId: 'ab12',
        name: 'lost',
        timestamp: '2026-12-05T19:40:47.122Z',
      }),
    ])
    await h.node('m').should.equal('0 true 10 skew 0')
    await h.node('r').should.equal('0 false 0 skew 0')
  })

  test('a child that starts before its parent is drawn at the start of the parent', async function () {
    const h = TraceModelHarness.create([
      span({
        spanId: 'p',
        name: 'parent',
        timestamp: '2026-12-05T19:40:47.112Z',
        durationNs: 50_000_000,
      }),
      span({
        spanId: 'c',
        parentSpanId: 'p',
        name: 'child',
        serviceName: 'shop-web',
        timestamp: '2026-12-05T19:40:47.100Z',
      }),
    ])
    await h.node('c').should.equal('1 false 0 skew 12')
  })

  test('each service keeps one of 8 colours, from a hash of its name (FR-1)', async function () {
    const h = TraceModelHarness.create()
    await h.color('shop-api').should.equal(serviceColor('shop-api'))
    await h.color('shop-api').should.match(/^var\(--bd-svc-[0-7]\)$/)
    await h.color('api.stripe.com').should.match(/^var\(--bd-svc-[0-7]\)$/)
    await h.durations([SERVICE_COLORS]).should.eql(['8 ms'])
  })

  test('durations as text', async function () {
    await TraceModelHarness.create()
      .durations([1050, 725, 9, 0.4, 61_000, 999.4, 999.6, 1000])
      .should.eql(['1.05 s', '725 ms', '9 ms', '0.4 ms', '61 s', '999 ms', '1 s', '1 s'])
  })

  test('find a span: text, service:, status: and duration: (FR-6)', async function () {
    const h = TraceModelHarness.create()
    await h
      .matches('service:shop-recs')
      .should.eql(['GET /recs', 'redis GET', 'SELECT similar_items'])
    await h
      .matches('status:error duration:>700ms')
      .should.eql(['POST /orders', 'POST /orders', 'PaymentService.charge'])
    await h.matches('duration:<5ms').should.eql(['redis GET', 'PaymentFailedJob send'])
    await h.matches('stripe').should.eql(['POST /v1/payment_intents'])
    await h.matches('EMAIL service:shop-notify').should.eql(['POST /email'])
    await h.matches('two-step').should.eql(['PaymentService.charge'])
    await h.matches('').should.have.length(15)
  })
})
