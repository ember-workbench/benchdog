// The demo trace of the code links PRD (docs/prd/2026-12-05-trace-code-links): a failed
// POST /orders across 6 services, 15 spans, 1.05 s. The tests, the stories and the demo use it.
import { otlpAttributes } from '@benchdog-ts/core'
import type { LogRecord, SpanRecord } from '@benchdog-ts/core'

export const DEMO_TRACE_ID = '7bf92f3577b34da6a3ce929d0e0e4736'
/** The start of the trace. */
export const DEMO_TRACE_START = Date.parse('2026-12-05T19:40:47.112Z')

interface SpanSpec {
  id: string
  parent: string
  name: string
  service: string
  kind: string
  /** The start, in ms after the start of the trace. */
  at: number
  ms: number
  error?: string
  attributes?: Record<string, string>
}

/** The code metadata of release 1.2: each service sends the VCS resource attributes. */
const VCS = {
  'service.version': '1.2',
  'vcs.repository.url.full': 'https://github.com/alder/shop',
  'vcs.ref.head.revision': '3f9a2c1d8e7b6a5c4d3e2f1a0b9c8d7e6f5a4b3c',
}

const RESOURCE: Record<string, Record<string, string>> = {
  'shop-web': VCS,
  'shop-api': VCS,
  'shop-recs': VCS,
  'shop-worker': VCS,
  'shop-notify': VCS,
}

/** The spans: the id is the 16 hex digits of the span id. */
const SPANS: SpanSpec[] = [
  {
    id: 'a1',
    parent: '',
    name: 'click [data-test-place-order]',
    service: 'shop-web',
    kind: 'Internal',
    at: 0,
    ms: 940,
    attributes: {
      'benchdog.replay.id': 'replay-checkout',
      'user.id': 'user:1042',
      'code.function.name': 'placeOrder',
      'code.file.path': 'src/checkout/checkout.ts',
      'code.line.number': '84',
    },
  },
  {
    id: 'a2',
    parent: 'a1',
    name: 'POST /orders',
    service: 'shop-web',
    kind: 'Client',
    at: 20,
    ms: 880,
    error: '402',
    attributes: {
      'http.request.method': 'POST',
      'url.full': 'https://shop.example/orders',
      'http.response.status_code': '402',
      'server.address': 'shop.example',
    },
  },
  {
    id: 'a3',
    parent: 'a2',
    name: 'POST /orders',
    service: 'shop-api',
    kind: 'Server',
    at: 35,
    ms: 845,
    error: '402',
    attributes: {
      'http.request.method': 'POST',
      'http.route': '/orders',
      'http.response.status_code': '402',
      'code.function.name': 'OrdersController#create',
      'code.file.path': 'app/controllers/orders_controller.rb',
      'code.line.number': '42',
    },
  },
  {
    id: 'a4',
    parent: 'a3',
    name: 'SELECT products',
    service: 'shop-api',
    kind: 'Client',
    at: 40,
    ms: 9,
    attributes: {
      'db.system.name': 'postgresql',
      'db.query.text': 'SELECT * FROM products WHERE id IN ($1, $2, $3)',
    },
  },
  {
    id: 'a5',
    parent: 'a3',
    name: 'GET /recs',
    service: 'shop-api',
    kind: 'Client',
    at: 52,
    ms: 78,
    attributes: {
      'http.request.method': 'GET',
      'url.full': 'http://recs.internal/recs',
      'server.address': 'recs.internal',
    },
  },
  {
    id: 'a6',
    parent: 'a5',
    name: 'GET /recs',
    service: 'shop-recs',
    kind: 'Server',
    at: 56,
    ms: 70,
    attributes: {
      'http.route': '/recs',
      'code.function.name': 'recs.views.recommendations',
      'code.file.path': 'recs/views.py',
      'code.line.number': '31',
    },
  },
  {
    id: 'a7',
    parent: 'a6',
    name: 'redis GET',
    service: 'shop-recs',
    kind: 'Client',
    at: 58,
    ms: 3,
    attributes: { 'db.system.name': 'redis' },
  },
  {
    id: 'a8',
    parent: 'a6',
    name: 'SELECT similar_items',
    service: 'shop-recs',
    kind: 'Client',
    at: 64,
    ms: 54,
    attributes: { 'db.system.name': 'postgresql' },
  },
  {
    id: 'a9',
    parent: 'a3',
    name: 'PaymentService.charge',
    service: 'shop-api',
    kind: 'Internal',
    at: 135,
    ms: 725,
    error: 'PaymentDeclined: card_declined',
    attributes: {
      'code.function.name': 'PaymentService#charge',
      'code.file.path': 'app/services/payment_service.rb',
      'code.line.number': '18',
      'benchdog.flag.new-checkout': 'two-step',
    },
  },
  {
    id: 'aa',
    parent: 'a9',
    name: 'POST /v1/payment_intents',
    service: 'shop-api',
    kind: 'Client',
    at: 140,
    ms: 690,
    error: '402',
    attributes: {
      'http.request.method': 'POST',
      'url.full': 'https://api.stripe.com/v1/payment_intents',
      'server.address': 'api.stripe.com',
      'http.response.status_code': '402',
    },
  },
  {
    id: 'ab',
    parent: 'a3',
    name: 'INSERT audit_log',
    service: 'shop-api',
    kind: 'Client',
    at: 862,
    ms: 8,
    attributes: { 'db.system.name': 'postgresql' },
  },
  {
    id: 'ac',
    parent: 'a3',
    name: 'PaymentFailedJob send',
    service: 'shop-api',
    kind: 'Producer',
    at: 872,
    ms: 3,
    attributes: { 'messaging.operation.type': 'send' },
  },
  {
    id: 'ad',
    parent: 'ac',
    name: 'PaymentFailedJob process',
    service: 'shop-worker',
    kind: 'Consumer',
    at: 900,
    ms: 150,
    attributes: {
      'messaging.operation.type': 'process',
      'code.function.name': 'PaymentFailedJob#perform',
      'code.file.path': 'app/jobs/payment_failed_job.rb',
      'code.line.number': '7',
    },
  },
  {
    id: 'ae',
    parent: 'ad',
    name: 'POST /email',
    service: 'shop-worker',
    kind: 'Client',
    at: 960,
    ms: 70,
    attributes: { 'url.full': 'http://notify.internal/email', 'server.address': 'notify.internal' },
  },
  {
    id: 'af',
    parent: 'ae',
    name: 'POST /email',
    service: 'shop-notify',
    kind: 'Server',
    at: 965,
    ms: 60,
    attributes: {
      'http.route': '/email',
      'code.function.name': 'sendEmail',
      'code.file.path': 'src/email.ts',
      'code.line.number': '12',
    },
  },
]

const spanId = (id: string) => id.padStart(16, '0')

/** The ISO time of a time in ms after the start of a trace that starts at `start`. */
const iso = (start: number, ms: number) => new Date(start + ms).toISOString()

/** The 15 spans of the demo trace, with a trace id and a start time. */
export function demoTraceSpans(traceId = DEMO_TRACE_ID, start = DEMO_TRACE_START): SpanRecord[] {
  return SPANS.map(s => ({
    timestamp: iso(start, s.at),
    traceId,
    spanId: spanId(s.id),
    parentSpanId: s.parent ? spanId(s.parent) : '',
    name: s.name,
    kind: s.kind,
    serviceName: s.service,
    durationNs: s.ms * 1_000_000,
    statusCode: s.error ? 'Error' : 'Unset',
    statusMessage: s.error ?? '',
    attributes: { ...s.attributes },
    resource: { 'service.name': s.service, ...RESOURCE[s.service] },
  }))
}

/** The span id of a span of the demo trace by its short id (`a9` is PaymentService.charge). */
export const demoSpanId = spanId

/** A frame of the app, with the code around it when the demo has it. */
const appFrame = (fn: string, file: string, line: number, context?: [number, string[]]) => ({
  function: fn,
  file,
  line,
  inApp: true,
  ...(context ? { context: { start: context[0], hit: line, lines: context[1] } } : {}),
})

/** A frame of a library. */
const libraryFrame = (fn: string, file: string, line: number) => ({
  function: fn,
  file,
  line,
  inApp: false,
})

/** The frames of the browser error (OBSERVE.md section 11.3): 2 in app, 9 in node_modules. */
export const CARD_ERROR_FRAMES = [
  appFrame('placeOrder', 'src/checkout/checkout.ts', 88, [
    85,
    [
      '  const res = await postOrder(cart)',
      '  if (res.status === 402) {',
      '    const body = await res.json()',
      '    throw new CardError(body.message)',
      '  }',
    ],
  ]),
  appFrame('onPlaceOrder', 'src/checkout/checkout.ts', 71),
  ...Array.from({ length: 9 }, (_, i) =>
    libraryFrame(
      i < 5 ? 'invokeHelper' : 'runTask',
      `node_modules/${i < 5 ? 'ember-source' : '@glimmer/runtime'}/dist/index.js`,
      100 + i,
    ),
  ),
]

/** The frames of the backend error: 2 in app, 23 in gems. */
export const PAYMENT_DECLINED_FRAMES = [
  appFrame('PaymentService#charge', 'app/services/payment_service.rb', 27, [
    24,
    [
      '      amount: order.total_cents, currency: order.currency,',
      '      payment_method: order.payment_method_id, confirm: true)',
      '  rescue Stripe::CardError => e',
      '    raise PaymentDeclined.new(order, e.code)',
      '  end',
    ],
  ]),
  appFrame('OrdersController#create', 'app/controllers/orders_controller.rb', 48),
  ...Array.from({ length: 23 }, (_, i) =>
    libraryFrame(
      i < 15 ? 'process_action' : 'request',
      `/usr/local/bundle/gems/${i < 15 ? 'actionpack-8.1.0/lib/action_controller/metal.rb' : 'stripe-12.0.0/lib/stripe/api_requestor.rb'}`,
      200 + i,
    ),
  ),
]

/** The fingerprints of the two issues of the demo trace. */
export const CARD_ERROR_ISSUE = 'f1c9a7e5b3d1f9e7c5a3b1d9f7e5c3a1b9d7f5e3c1a9b7d5f3e1c9a7b5d3f1e9'
export const PAYMENT_DECLINED_ISSUE =
  'e3c1a7f0b2d4c6e8a0b2c4d6e8f0a1b3c5d7e9f1a3b5c7d9e1f3a5b7c9d1e3f5'

interface TraceLog {
  /** The key of its span. */
  span: string
  /** The time after the start of the trace, in ms. */
  at: number
  service: string
  level: 'INFO' | 'WARN' | 'ERROR'
  body: string
  attributes?: Record<string, string>
}

/** The 6 log records of the demo trace: 2 of PaymentService.charge, and the browser error. */
const TRACE_LOGS: TraceLog[] = [
  {
    span: 'a3',
    at: 36,
    service: 'shop-api',
    level: 'INFO',
    body: 'Started POST "/orders" for 203.0.113.7',
    attributes: {
      'code.function.name': 'OrdersController#create',
      'code.file.path': 'app/controllers/orders_controller.rb',
      'code.line.number': '43',
    },
  },
  {
    span: 'a9',
    at: 830,
    service: 'shop-api',
    level: 'WARN',
    body: 'Card declined for order 10481',
    attributes: {
      'code.function.name': 'PaymentService#charge',
      'code.file.path': 'app/services/payment_service.rb',
      'code.line.number': '26',
    },
  },
  {
    span: 'a9',
    at: 858,
    service: 'shop-api',
    level: 'ERROR',
    body: '',
    attributes: {
      'exception.type': 'PaymentDeclined',
      'exception.message': 'card_declined',
      'exception.stacktrace':
        'PaymentDeclined: card_declined\n  app/services/payment_service.rb:27:in `charge`',
      'benchdog.fingerprint': PAYMENT_DECLINED_ISSUE,
      'benchdog.frames': JSON.stringify(PAYMENT_DECLINED_FRAMES),
      'code.function.name': 'PaymentService#charge',
      'code.file.path': 'app/services/payment_service.rb',
      'code.line.number': '27',
    },
  },
  {
    span: 'a2',
    at: 902,
    service: 'shop-web',
    level: 'ERROR',
    body: '',
    attributes: {
      'benchdog.kind': 'error',
      'exception.type': 'CardError',
      'exception.message': 'Your card was declined.',
      'exception.stacktrace':
        'CardError: Your card was declined.\n    at placeOrder (src/checkout/checkout.ts:88:11)',
      'benchdog.fingerprint': CARD_ERROR_ISSUE,
      'benchdog.frames': JSON.stringify(CARD_ERROR_FRAMES),
      'benchdog.replay.id': 'replay-checkout',
      'user.id': 'user:1042',
      'url.path': '/checkout',
    },
  },
  {
    span: 'ad',
    at: 1000,
    service: 'shop-worker',
    level: 'INFO',
    body: 'PaymentFailedJob: email queued for order 10481',
  },
  {
    span: 'af',
    at: 1020,
    service: 'shop-notify',
    level: 'INFO',
    body: 'Email sent: payment_failed',
  },
]

/** The log records of the demo trace. */
export function demoTraceLogs(traceId = DEMO_TRACE_ID, start = DEMO_TRACE_START): LogRecord[] {
  return TRACE_LOGS.map(({ span, at, service, level, body, attributes }) => ({
    timestamp: iso(start, at),
    traceId,
    spanId: spanId(span),
    severityText: level,
    severityNumber: SEVERITY[level]!,
    serviceName: service,
    body,
    eventName: '',
    attributes: { ...attributes },
    resource: { 'service.name': service, ...RESOURCE[service] },
  }))
}

const KINDS: Record<string, number> = {
  Internal: 1,
  Server: 2,
  Client: 3,
  Producer: 4,
  Consumer: 5,
}
const SEVERITY: Record<string, number> = { INFO: 9, WARN: 13, ERROR: 17 }
const nanos = (iso: string) => `${BigInt(Date.parse(iso)) * 1_000_000n}`

/** The OTLP/JSON resource of a service in an environment. */
const otlpResource = (resource: Record<string, string>, environment: string) => ({
  attributes: otlpAttributes({ ...resource, 'deployment.environment.name': environment }),
})

/**
 * The spans and the logs as OTLP/JSON requests (`ingestTraces` and `ingestLogs` of the memory
 * store): one resource for each service.
 */
export function demoTraceOtlp(spans: SpanRecord[], logs: LogRecord[], environment: string) {
  const services = [...new Set([...spans, ...logs].map(r => r.serviceName))]
  const resourceOf = (service: string) =>
    otlpResource(
      [...spans, ...logs].find(r => r.serviceName === service)?.resource ?? {
        'service.name': service,
      },
      environment,
    )
  return {
    traces: {
      resourceSpans: services
        .filter(s => spans.some(x => x.serviceName === s))
        .map(service => ({
          resource: resourceOf(service),
          scopeSpans: [
            {
              spans: spans
                .filter(s => s.serviceName === service)
                .map(s => ({
                  traceId: s.traceId,
                  spanId: s.spanId,
                  ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
                  name: s.name,
                  kind: KINDS[s.kind] ?? 0,
                  startTimeUnixNano: nanos(s.timestamp),
                  endTimeUnixNano: `${BigInt(nanos(s.timestamp)) + BigInt(s.durationNs)}`,
                  attributes: otlpAttributes(s.attributes),
                  ...(s.statusCode === 'Error'
                    ? { status: { code: 2, message: s.statusMessage } }
                    : {}),
                })),
            },
          ],
        })),
    },
    logs: {
      resourceLogs: services
        .filter(s => logs.some(x => x.serviceName === s))
        .map(service => ({
          resource: resourceOf(service),
          scopeLogs: [
            {
              logRecords: logs
                .filter(l => l.serviceName === service)
                .map(l => ({
                  timeUnixNano: nanos(l.timestamp),
                  traceId: l.traceId,
                  spanId: l.spanId,
                  severityText: l.severityText,
                  severityNumber: SEVERITY[l.severityText] ?? l.severityNumber,
                  ...(l.body ? { body: { stringValue: l.body } } : {}),
                  attributes: otlpAttributes(l.attributes),
                })),
            },
          ],
        })),
    },
  }
}
