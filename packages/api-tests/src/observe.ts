import '@harnessed-ts/should/register'

import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { describe, it } from 'vitest'

import { SENT_EMAILS } from './alert-outbox.js'

import type { Host } from './index.js'

const ns = (iso: string, ms = 0) => `${BigInt(Date.parse(iso) + ms) * 1_000_000n}`

/** An event of a unit, on 2026-12-05 (outside the ranges of the other tests). */
const unitEvent = (
  minute: number,
  name: string,
  unit: string,
  extra: Record<string, unknown> = {},
) => ({
  timeUnixNano: ns(`2026-12-05T10:${String(minute).padStart(2, '0')}:00Z`),
  eventName: name,
  attributes: [
    { key: 'user.id', value: { stringValue: unit } },
    ...Object.entries(extra).map(([key, value]) => ({
      key,
      value: typeof value === 'number' ? { doubleValue: value } : { stringValue: String(value) },
    })),
  ],
})
const exposed = (unit: string, variant: string) =>
  unitEvent(0, 'feature_flag.evaluation', unit, {
    'feature_flag.key': 'checkout',
    'feature_flag.result.variant': variant,
  })

/**
 * The experiment data: 3 units for each variation of the flag `checkout`. `blue` sells more,
 * and shows an error to each of its units.
 */
const EXPERIMENT_RECORDS = [
  ...['c1', 'c2', 'c3'].map(u => exposed(`user:${u}`, 'control')),
  ...['t1', 't2', 't3'].map(u => exposed(`user:${u}`, 'blue')),
  unitEvent(5, 'purchase', 'user:c1', { total: 10 }),
  unitEvent(5, 'purchase', 'user:c2', { total: 12 }),
  unitEvent(5, 'purchase', 'user:c3', { total: 11 }),
  unitEvent(5, 'purchase', 'user:t1', { total: 20 }),
  unitEvent(5, 'purchase', 'user:t2', { total: 22 }),
  unitEvent(5, 'purchase', 'user:t3', { total: 21 }),
  ...['t1', 't2', 't3'].map(u => unitEvent(6, 'error.shown', `user:${u}`)),
]

const resource = (environment: string) => ({
  attributes: [
    { key: 'service.name', value: { stringValue: 'shop' } },
    { key: 'deployment.environment.name', value: { stringValue: environment } },
  ],
})

/**
 * A webhook and Slack receiver on a free port, as a harness: it keeps each POST. The contract
 * host sends the alerts to it.
 */
export class AlertReceiverHarness extends ComponentHarness {
  static async start(): Promise<AlertReceiverHarness> {
    const harness = new AlertReceiverHarness({ driver: 'none' })
    const server = createServer((req, res) => {
      let body = ''
      req.on('data', chunk => (body += String(chunk)))
      req.on('end', () => {
        harness.received.push({
          path: req.url ?? '',
          signature: String(req.headers['x-benchdog-signature'] ?? ''),
          body,
        })
        res.writeHead(200).end('ok')
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    harness.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    harness.close = () =>
      new Promise<void>(resolve => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
    return harness
  }

  url = ''
  received: { path: string; signature: string; body: string }[] = []
  close: () => Promise<void> = async () => undefined

  /** Each POST as `<path> <alert lines or text>`. */
  async posts(): Promise<string[]> {
    return this.received.map(r => {
      const body = JSON.parse(r.body) as { text?: string; alerts?: { message: string }[] }
      return `${r.path} ${body.text ?? (body.alerts ?? []).map(a => a.message).join(' | ')}`
    })
  }

  /**
   * Does each POST to `path` have a valid signature for the secret? The contract runs with no
   * built package (the Ruby and Python jobs), so it checks the HMAC with `node:crypto`.
   */
  async signed(path: string, secret: string): Promise<boolean[]> {
    return this.received
      .filter(r => r.path === path)
      .map(
        r => r.signature === `sha256=${createHmac('sha256', secret).update(r.body).digest('hex')}`,
      )
  }

  /** The emails of the host, as `<to> <subject>`. */
  async emails(): Promise<string[]> {
    return SENT_EMAILS.map(e => `${e.to} ${e.subject}`)
  }
}
Harness({ host: testId('benchdog-alert-receiver') as Selector })(
  AlertReceiverHarness as abstract new (
    env: EnvConfig,
    parentScope?: readonly Selector[],
  ) => unknown,
  undefined as never,
)

/** The fingerprint of the issue of the fixture. */
export const ISSUE = 'c'.repeat(64)

/** A source map of `assets/app-3f9a2c1d.js`: column 101 of line 1 is `renderCart` in `src/cart.ts:10:3`. */
export const CART_MAP = JSON.stringify({
  version: 3,
  sources: ['src/cart.ts'],
  names: ['renderCart'],
  mappings: 'oGASEA',
})

/** A chunk of the session replay `replay-1`. */
const replayChunk = (time: string, seq: number, events: unknown[]) => ({
  timeUnixNano: ns(time),
  eventName: 'benchdog.replay',
  body: { stringValue: JSON.stringify(events) },
  attributes: [
    { key: 'benchdog.replay.id', value: { stringValue: 'replay-1' } },
    { key: 'benchdog.replay.seq', value: { intValue: String(seq) } },
    { key: 'session.id', value: { stringValue: 'session-1' } },
  ],
})

/**
 * A browser error on 2026-12-02, as the RUM sends it. A record from before OBSERVE.md 0.7 has no
 * browser.
 */
const browserError = (
  time: string,
  message: string,
  userId: string,
  browser?: [string, string],
) => ({
  timeUnixNano: ns(time),
  severityText: 'ERROR',
  severityNumber: 17,
  traceId: '2af7651916cd43dd8448eb211c80319c',
  spanId: 'c7ad6b7169203331',
  attributes: [
    { key: 'user.id', value: { stringValue: userId } },
    { key: 'exception.type', value: { stringValue: 'TypeError' } },
    { key: 'exception.message', value: { stringValue: message } },
    {
      key: 'exception.stacktrace',
      value: {
        stringValue: `TypeError: ${message}\n    at a (https://shop.example/assets/app-3f9a2c1d.js:1:101)`,
      },
    },
    { key: 'benchdog.fingerprint', value: { stringValue: ISSUE } },
    { key: 'benchdog.breadcrumbs', value: { stringValue: '["click [data-test-pay]"]' } },
    { key: 'url.path', value: { stringValue: '/cart' } },
    { key: 'benchdog.replay.id', value: { stringValue: 'replay-1' } },
    ...(browser
      ? [
          { key: 'user_agent.name', value: { stringValue: browser[0] } },
          { key: 'user_agent.version', value: { stringValue: browser[1] } },
        ]
      : []),
  ],
})

/** A source map with `sourcesContent`: column 101 of line 1 is `placeOrder` at line 10, column 3. */
export const CHECKOUT_MAP = JSON.stringify({
  version: 3,
  sources: ['app/checkout/checkout.ts'],
  sourcesContent: [
    Array.from({ length: 12 }, (_, i) => `// line ${i + 1}`)
      .map((line, i) => (i === 9 ? "  if (!res.ok) throw new CardError('declined')" : line))
      .join('\n'),
  ],
  names: ['placeOrder'],
  mappings: 'oGASEA',
})

const MAC_CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/** A chunk of a replay of a new SDK in development, with the summary attributes (section 8.2). */
const summaryChunk = (
  time: string,
  replay: string,
  seq: number,
  attributes: Record<string, string>,
) => ({
  timeUnixNano: ns(time),
  eventName: 'benchdog.replay',
  body: { stringValue: JSON.stringify([{ type: 3, timestamp: Date.parse(time), data: { seq } }]) },
  attributes: Object.entries({
    'benchdog.replay.id': replay,
    'benchdog.replay.seq': String(seq),
    'session.id': 's-81c2',
    'user.id': 'user:1042',
    ...attributes,
  }).map(([key, value]) => ({ key, value: { stringValue: value } })),
})

/** The replays of one session in development on 2026-12-05, and the error of page load 2. */
const SESSION_LOGS = {
  resource: {
    attributes: [
      ...resource('development').attributes,
      { key: 'service.version', value: { stringValue: '2026.12.4' } },
    ],
  },
  scopeLogs: [
    {
      logRecords: [
        summaryChunk('2026-12-05T10:00:00Z', 'replay-product', 0, {
          'benchdog.replay.page': '1',
          'benchdog.replay.url': 'https://shop.example/products/oak-desk',
          'user_agent.original': MAC_CHROME,
        }),
        summaryChunk('2026-12-05T10:01:00Z', 'replay-checkout', 0, {
          'benchdog.replay.page': '2',
          'benchdog.replay.url': 'https://shop.example/checkout',
          'user_agent.original': MAC_CHROME,
          'benchdog.replay.errors': '1',
          'benchdog.replay.failed_requests': '1',
          'benchdog.replay.console_errors': '2',
        }),
        // Chunk 1 is missing.
        summaryChunk('2026-12-05T10:01:10Z', 'replay-checkout', 2, { 'benchdog.replay.page': '2' }),
        {
          timeUnixNano: ns('2026-12-05T10:01:05Z'),
          severityText: 'ERROR',
          severityNumber: 17,
          traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
          spanId: '00f067aa0ba902b7',
          attributes: [
            { key: 'exception.type', value: { stringValue: 'CardError' } },
            { key: 'exception.message', value: { stringValue: 'Your card was declined.' } },
            {
              key: 'exception.stacktrace',
              value: {
                stringValue:
                  'CardError: Your card was declined.\n    at a (https://shop.example/assets/app-3f9a2c1d.js:1:101)',
              },
            },
            { key: 'benchdog.fingerprint', value: { stringValue: 'f'.repeat(64) } },
            { key: 'benchdog.replay.id', value: { stringValue: 'replay-checkout' } },
          ],
        },
      ],
    },
  ],
}

/** The trace of the code links: a failed checkout in the browser and its backend cause. */
export const CODE_TRACE = '7bf92f3577b34da6a3ce929d0e0e4736'
/** The fingerprints of the browser error and of the backend exception of {@link CODE_TRACE}. */
export const BROWSER_ISSUE = '1'.repeat(64)
export const BACKEND_ISSUE = '2'.repeat(64)
/** A trace of more than 20,000 spans, in `regulated` on 2026-12-01 (NFR-1 of the code PRD). */
export const LARGE_TRACE = '8bf92f3577b34da6a3ce929d0e0e4736'
const PAY = 'app/services/payment_service.rb'
const COMMIT = '3f9a2c1d8e7b6a5c4d3e2f1a0b9c8d7e6f5a4b3c'

const strings = (attributes: Record<string, string | number>) =>
  Object.entries(attributes).map(([key, value]) => ({
    key,
    value: typeof value === 'number' ? { intValue: String(value) } : { stringValue: value },
  }))
/** A service in production on 2026-12-04, with its release and resource attributes. */
const codeResource = (service: string, release: string, extra: Record<string, string> = {}) => ({
  attributes: strings({
    'service.name': service,
    'deployment.environment.name': 'production',
    'service.version': release,
    ...extra,
  }),
})
const at = (ms: number) => ns('2026-12-04T10:00:00Z', ms)
const origin = (file: string, line: number, fn: string) => ({
  'code.file.path': file,
  'code.line.number': line,
  'code.function.name': fn,
})
const codeSpan = (
  spanId: string,
  parentSpanId: string,
  name: string,
  ms: number,
  duration: number,
  attributes: Record<string, string | number>,
) => ({
  traceId: CODE_TRACE,
  spanId,
  ...(parentSpanId ? { parentSpanId } : {}),
  name,
  kind: 2,
  startTimeUnixNano: at(ms),
  endTimeUnixNano: at(ms + duration),
  attributes: strings(attributes),
})
const PAY_FRAMES = JSON.stringify([
  {
    function: 'PaymentService#charge',
    file: PAY,
    line: 27,
    inApp: true,
    context: {
      start: 24,
      hit: 27,
      lines: [
        '  def charge',
        '    intent = create',
        '    return if intent.ok?',
        '    raise PaymentDeclined',
        '  end',
      ],
    },
  },
  {
    function: 'call',
    file: '/usr/lib/ruby/gems/3.3.0/gems/stripe-12/lib/x.rb',
    line: 9,
    inApp: false,
  },
])
const codeError = (
  ms: number,
  spanId: string,
  print: string,
  type: string,
  message: string,
  attributes: Record<string, string>,
) => ({
  timeUnixNano: at(ms),
  severityText: 'ERROR',
  severityNumber: 17,
  body: { stringValue: `${type}: ${message}` },
  traceId: CODE_TRACE,
  spanId,
  attributes: strings({
    'exception.type': type,
    'exception.message': message,
    'benchdog.fingerprint': print,
    ...attributes,
  }),
})

/** The code links data: the browser (`shop-web` 1.1) and the backend (`shop-api` 1.2). */
const CODE_LOGS = [
  {
    resource: codeResource('shop-web', '1.1'),
    scopeLogs: [
      {
        logRecords: [
          codeError(1000, 'a100000000000001', BROWSER_ISSUE, 'CardError', 'declined', {
            'exception.stacktrace':
              'CardError: declined\n    at a (https://shop.example/assets/app-3f9a2c1d.js:1:101)\n    at b (https://shop.example/assets/vendor.js:2:5)',
          }),
        ],
      },
    ],
  },
  {
    resource: codeResource('shop-api', '1.2', {
      'vcs.repository.url.full': 'https://github.com/alder/shop',
      'vcs.ref.head.revision': COMMIT,
    }),
    scopeLogs: [
      {
        logRecords: [
          {
            timeUnixNano: at(400),
            severityText: 'WARN',
            severityNumber: 13,
            body: { stringValue: 'Card declined' },
            traceId: CODE_TRACE,
            spanId: 'a200000000000002',
            attributes: strings(origin(PAY, 26, 'PaymentService#charge')),
          },
          codeError(500, 'a200000000000002', BACKEND_ISSUE, 'PaymentDeclined', 'card_declined', {
            'benchdog.frames': PAY_FRAMES,
          }),
        ],
      },
    ],
  },
]
const CODE_SPANS = [
  {
    resource: codeResource('shop-web', '1.1'),
    scopeSpans: [
      {
        spans: [
          // The code origin of a browser span is a minified file (FR-5 of the code PRD).
          codeSpan('a100000000000001', '', 'POST /orders', 0, 900, {
            'code.file.path': 'https://shop.example/assets/app-3f9a2c1d.js',
            'code.line.number': 1,
            'code.column.number': 101,
            'code.function.name': 'a',
          }),
        ],
      },
    ],
  },
  {
    resource: codeResource('shop-api', '1.2', {
      'vcs.repository.url.full': 'https://github.com/alder/shop',
      'vcs.ref.head.revision': COMMIT,
    }),
    scopeSpans: [
      {
        spans: [
          {
            ...codeSpan(
              'a200000000000001',
              'a100000000000001',
              'POST /orders',
              100,
              700,
              origin('app/controllers/orders_controller.rb', 12, 'OrdersController#create'),
            ),
            status: { code: 2 },
          },
          codeSpan(
            'a200000000000002',
            'a200000000000001',
            'PaymentService.charge',
            150,
            600,
            origin(PAY, 18, 'PaymentService#charge'),
          ),
        ],
      },
    ],
  },
  {
    resource: resource('regulated'),
    scopeSpans: [
      {
        spans: Array.from({ length: 20_001 }, (_, i) => ({
          traceId: LARGE_TRACE,
          spanId: (i + 1).toString(16).padStart(16, '0'),
          name: `span ${i}`,
          kind: 1,
          startTimeUnixNano: ns('2026-12-01T10:00:00Z', i),
          endTimeUnixNano: ns('2026-12-01T10:00:00Z', i + 1),
        })),
      },
    ],
  },
]

/**
 * The OTLP data that a host MUST put in its Observe store for {@link observeApiContract}. The
 * environments are those of the admin API contract fixture.
 */
export const OBSERVE_FIXTURE = {
  logs: {
    resourceLogs: [
      SESSION_LOGS,
      {
        resource: {
          attributes: [
            ...resource('production').attributes,
            { key: 'service.version', value: { stringValue: '1.1' } },
          ],
        },
        scopeLogs: [
          {
            logRecords: [
              browserError('2026-12-02T10:00:00Z', 'No user', 'user:eve'),
              browserError('2026-12-02T11:00:00Z', 'No user 2', 'user:bo', ['Safari', '18']),
            ],
          },
        ],
      },
      {
        resource: resource('production'),
        scopeLogs: [
          {
            logRecords: [
              { timeUnixNano: ns('2026-12-03T10:00:00Z'), eventName: 'checkout.completed' },
              // Two chunks of a session replay. They are not events.
              replayChunk('2026-12-03T10:00:05Z', 1, [{ type: 3, timestamp: 2 }]),
              replayChunk('2026-12-03T10:00:00Z', 0, [
                { type: 4, timestamp: 0 },
                { type: 2, timestamp: 1 },
              ]),
              {
                timeUnixNano: ns('2026-12-03T10:00:06Z'),
                eventName: 'benchdog.replay',
                body: { stringValue: 'not json' },
                attributes: [
                  { key: 'benchdog.replay.id', value: { stringValue: 'replay-1' } },
                  { key: 'benchdog.replay.seq', value: { intValue: '2' } },
                ],
              },
              { timeUnixNano: ns('2026-12-03T10:30:00Z'), eventName: 'checkout.completed' },
              { timeUnixNano: ns('2026-12-03T11:15:00Z'), eventName: 'cart.viewed' },
              {
                timeUnixNano: ns('2026-12-03T11:20:00Z'),
                eventName: 'cart.viewed',
                attributes: [{ key: 'benchdog.reject', value: { stringValue: 'TYPE /items' } }],
              },
              ...EXPERIMENT_RECORDS,
              {
                timeUnixNano: ns('2026-12-05T09:00:00Z'),
                eventName: 'signup.completed',
                attributes: [{ key: 'user.id', value: { stringValue: 'user:eve' } }],
              },
              {
                timeUnixNano: ns('2026-12-05T08:00:00Z'),
                eventName: 'page.opened',
                attributes: [{ key: 'benchdog.anonymous_id', value: { stringValue: 'anon-1' } }],
              },
              {
                timeUnixNano: ns('2026-12-03T10:00:01Z'),
                severityText: 'ERROR',
                severityNumber: 17,
                body: { stringValue: 'Payment failed' },
                traceId: '0af7651916cd43dd8448eb211c80319c',
                spanId: 'b7ad6b7169203331',
              },
              {
                timeUnixNano: ns('2026-12-03T10:00:02Z'),
                severityText: 'INFO',
                severityNumber: 9,
                body: { stringValue: 'Cart saved' },
              },
            ],
          },
        ],
      },
      ...CODE_LOGS,
    ],
  },
  traces: {
    resourceSpans: [
      ...CODE_SPANS,
      {
        // The kept trace of the failed request of replay-checkout (FR-16).
        resource: resource('development'),
        scopeSpans: [
          {
            spans: [
              {
                traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
                spanId: '00f067aa0ba902b7',
                name: 'POST /orders',
                kind: 3,
                startTimeUnixNano: ns('2026-12-05T10:01:04Z'),
                endTimeUnixNano: ns('2026-12-05T10:01:04Z', 900),
                attributes: [
                  { key: 'benchdog.replay', value: { boolValue: true } },
                  { key: 'benchdog.replay.id', value: { stringValue: 'replay-checkout' } },
                ],
              },
            ],
          },
        ],
      },
      {
        resource: resource('production'),
        scopeSpans: [
          {
            spans: [
              {
                // An AI span (OTel GenAI conventions), in its own trace.
                traceId: '4af7651916cd43dd8448eb211c80319c',
                spanId: 'd7ad6b7169203331',
                name: 'chat gpt-4o',
                kind: 3,
                startTimeUnixNano: ns('2026-12-03T10:05:00Z'),
                endTimeUnixNano: ns('2026-12-03T10:05:00Z', 400),
                attributes: [
                  { key: 'gen_ai.operation.name', value: { stringValue: 'chat' } },
                  { key: 'gen_ai.provider.name', value: { stringValue: 'openai' } },
                  { key: 'gen_ai.request.model', value: { stringValue: 'gpt-4o' } },
                  { key: 'gen_ai.response.model', value: { stringValue: 'gpt-4o-2024-08-06' } },
                  { key: 'gen_ai.usage.input_tokens', value: { intValue: '120' } },
                  { key: 'gen_ai.usage.output_tokens', value: { intValue: '30' } },
                  { key: 'benchdog.gen_ai.cost_usd', value: { doubleValue: 0.0006 } },
                ],
              },
              {
                traceId: '0af7651916cd43dd8448eb211c80319c',
                spanId: 'b7ad6b7169203331',
                name: 'POST /checkout',
                kind: 2,
                startTimeUnixNano: ns('2026-12-03T10:00:01Z'),
                endTimeUnixNano: ns('2026-12-03T10:00:01Z', 250),
                status: { code: 2, message: 'boom' },
              },
            ],
          },
        ],
      },
    ],
  },
}

type User = 'alice' | 'eve' | 'val' | 'amy' | null

/** The Observe query routes of a host, over HTTP, as a harness. */
export class ObserveApiHarness extends ComponentHarness {
  static create(host: Host, user: User): ObserveApiHarness {
    const harness = new ObserveApiHarness({ driver: 'none' })
    harness.host = host
    harness.user = user
    return harness
  }

  host!: Host
  user: User = null

  private async get(
    path: string,
    method = 'GET',
    body?: unknown,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await fetch(`${this.host.baseUrl}${path}`, {
      method,
      headers: {
        ...(this.user ? { authorization: `Bearer ${this.user}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await response.text()
    return {
      status: response.status,
      body: (text ? JSON.parse(text) : {}) as Record<string, unknown>,
    }
  }

  /** A `POST` with a JSON body: `<status>`, or `<status> <code>` for a problem. */
  async post(path: string, body: unknown): Promise<string> {
    const { status, body: answer } = await this.get(path, 'POST', body)
    return status < 300 ? String(status) : `${status} ${String(answer.code)}`
  }

  /** `DELETE`: `<status>`, or `<status> <code>` for a problem. */
  async delete(path: string): Promise<string> {
    const { status, body } = await this.get(path, 'DELETE')
    return status < 300 ? String(status) : `${status} ${String(body.code)}`
  }

  /** The export of a subject: the ids, the event names, and the consent and alias counts. */
  async subject(environment: string, id: string) {
    const { body } = await this.get(
      `/observe/subjects/${encodeURIComponent(id)}?environment=${environment}`,
    )
    return {
      ids: body.ids,
      events: (body.events as { eventName: string }[]).map(e => e.eventName),
      consent: (body.consent as { choice: unknown; version: string }[]).map(
        c => `${c.version} ${JSON.stringify(c.choice)}`,
      ),
      aliases: (body.aliases as { anonymousId: string; actor: string }[]).map(
        a => `${a.anonymousId} ${a.actor}`,
      ),
    }
  }

  /** A `POST` with headers and no user: `<status> <body JSON>`. */
  async cron(path: string, secret: string): Promise<string> {
    const response = await fetch(`${this.host.baseUrl}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}` },
    })
    return `${response.status} ${await response.text()}`
  }

  /** The results of an experiment, in short: the arms, the sample ratio, and each comparison. */
  async results(path: string): Promise<string[]> {
    const { status, body } = await this.get(path)
    if (status !== 200) return [`${status} ${String(body.code)}`]
    const r = body as {
      arms: Record<string, number>
      srm: { mismatch: boolean }
      metrics: {
        id: string
        role: string
        comparisons: {
          variant: string
          control: { mean: number }
          treatment: { mean: number }
          significant: boolean
          harmful: boolean
        }[]
      }[]
    }
    return [
      `arms ${JSON.stringify(r.arms)} mismatch ${r.srm.mismatch}`,
      ...r.metrics.flatMap(m =>
        m.comparisons.map(
          c =>
            `${m.role} ${m.id} ${c.variant} ${c.control.mean} -> ${c.treatment.mean}${c.significant ? ' significant' : ''}${c.harmful ? ' harmful' : ''}`,
        ),
      ),
    ]
  }

  /** The fallthrough of a flag, and the status of an experiment. */
  async flagAndExperiment(environment: string, flag: string, experiment: string) {
    const f = (await this.get(`/environments/${environment}/flags/${flag}`)).body
    const list = (await this.get(`/observe/experiments?environment=${environment}`)).body
    const e = (list.experiments as { key: string; status: string; stoppedReason?: string }[]).find(
      x => x.key === experiment,
    )
    return { fallthrough: f.fallthrough, status: e?.status, stoppedReason: e?.stoppedReason }
  }

  /** A `PUT` with a JSON body: `<status>`, or `<status> <code>: <title>` for a problem. */
  async put(path: string, body: unknown): Promise<string> {
    const { status, body: answer } = await this.get(path, 'PUT', body)
    return status < 300
      ? String(status)
      : `${status} ${String(answer.code)}: ${String(answer.title)}`
  }

  /** The `salt` of the stored rules: `64 hex` for a salt that the server made. */
  async saltShape(environment: string): Promise<string> {
    const { body } = await this.get(`/observe/config?environment=${environment}`)
    const salt = (body.rules as { salt?: string }).salt ?? ''
    return /^[0-9a-f]{64}$/.test(salt) ? '64 hex' : salt
  }

  /** Each audit entry of the Observe config as `<seq> <action> <actor> <reason>`. */
  async configAudit(environment: string): Promise<string[]> {
    const { body } = await this.get(`/observe/config/audit?environment=${environment}`)
    return (
      body.entries as { seq: number; action: string; actor: { id: string }; reason?: string }[]
    ).map(e =>
      [e.seq, e.action, e.actor.id, ...(e.reason === undefined ? [] : [e.reason])].join(' '),
    )
  }

  /** The `after` of each entry of the Observe audit log, as JSON. */
  async configAuditAfter(environment: string): Promise<string[]> {
    const { body } = await this.get(`/observe/config/audit?environment=${environment}`)
    return (body.entries as { after: unknown }[]).map(e => JSON.stringify(e.after))
  }

  /** The `rules` field of `GET /client`. */
  async clientRules(environment: string): Promise<unknown> {
    return (await this.get(`/client?env=${environment}`)).body.rules ?? null
  }

  /** `<status>` and, for a problem, its code: `200`, `404 NOT_FOUND`. */
  async status(path: string): Promise<string> {
    const { status, body } = await this.get(path)
    return status < 300 ? String(status) : `${status} ${String(body.code)}`
  }

  async body(path: string): Promise<Record<string, unknown>> {
    return (await this.get(path)).body
  }

  /** Each trace as `<trace id 4 chars> <root> <spans> <errors> <duration ms>`, or the problem. */
  async traces(query: string): Promise<string[]> {
    const { status, body } = await this.get(`/observe/traces?${query}`)
    if (status !== 200) return [`${status} ${String(body.code)}`]
    return (
      body.traces as {
        traceId: string
        rootName: string
        spanCount: number
        errorCount: number
        durationNs: number
      }[]
    ).map(
      t =>
        `${t.traceId.slice(0, 4)} ${t.rootName} ${t.spanCount} ${t.errorCount} ${t.durationNs / 1e6}`,
    )
  }

  /**
   * The traces list (FR-10 of the code links PRD): each trace as `<trace id 4 chars> <root>
   * <spans> s<services> <service:ms,...>`, then the facets as `facets <service:count,...>
   * ok<n> error<n> <release:count,...> d<durations> p<p50>/<p95>/<p99>`. A problem gives
   * `<status> <code>: <title>`.
   */
  /**
   * `facets.hours` of `GET /observe/traces` (WI-3 of the console API data PRD), each as
   * `<bucket ISO> <traces> <errors>`.
   */
  async traceHours(query: string): Promise<string[]> {
    const { status, body } = await this.get(`/observe/traces?${query}`)
    if (status !== 200) return [`${status} ${String(body.code)}: ${String(body.title)}`]
    const hours = (body.facets as { hours: { bucket: number; traces: number; errors: number }[] })
      .hours
    return hours.map(h => `${new Date(h.bucket * 1000).toISOString()} ${h.traces} ${h.errors}`)
  }

  async traceList(query: string): Promise<string[]> {
    const { status, body } = await this.get(`/observe/traces?${query}`)
    if (status !== 200) return [`${status} ${String(body.code)}: ${String(body.title)}`]
    const counts = (map: Record<string, number>) =>
      Object.entries(map)
        .map(([key, n]) => `${key}:${n}`)
        .sort()
        .join(',')
    const traces = body.traces as {
      traceId: string
      rootName: string
      spanCount: number
      serviceCount: number
      services: Record<string, number>
    }[]
    const f = body.facets as {
      services: Record<string, number>
      status: { ok: number; error: number }
      releases: Record<string, number>
      durationsMs: number[]
      p50Ms: number
      p95Ms: number
      p99Ms: number
    }
    return [
      ...traces.map(
        t =>
          `${t.traceId.slice(0, 4)} ${t.rootName} ${t.spanCount} s${t.serviceCount} ${counts(t.services)}`,
      ),
      `facets ${counts(f.services)} ok${f.status.ok} error${f.status.error} ${counts(f.releases)} d${f.durationsMs.join(',')} p${f.p50Ms}/${f.p95Ms}/${f.p99Ms}`,
    ]
  }

  /** A `POST` with a JSON body: `<status>`, or `<status> <code>: <title>` for a problem. */
  async postJson(path: string, body: unknown): Promise<string> {
    const { status, body: answer } = await this.get(path, 'POST', body)
    return status < 300
      ? String(status)
      : `${status} ${String(answer.code)}: ${String(answer.title)}`
  }

  /**
   * A test alert of the channel form: `204`, or `<status> <code>: <title up to the first colon>`
   * (the rest of the title names the error of the network).
   */
  async testAlert(environment: string, channel: unknown): Promise<string> {
    const { status, body } = await this.get('/observe/alerts/test', 'POST', {
      environment,
      channel,
    })
    return status < 300
      ? String(status)
      : `${status} ${String(body.code)}: ${String(body.title).split(':')[0]}`
  }

  /** The alert channels as `<id> <kind> <target> <secret: 64 hex, or none>`. */
  async channels(environment: string): Promise<string[]> {
    const { body } = await this.get(`/observe/alerts?environment=${environment}`)
    return (body.channels as { id: string; kind: string; target: string; secret?: string }[]).map(
      c =>
        `${c.id} ${c.kind} ${c.target} ${c.secret && /^[0-9a-f]{64}$/.test(c.secret) ? '64 hex' : 'none'}`,
    )
  }

  /** The secret of a webhook channel (for an admin). */
  async channelSecret(environment: string, id: string): Promise<string> {
    const { body } = await this.get(`/observe/alerts?environment=${environment}`)
    return (body.channels as { id: string; secret?: string }[]).find(c => c.id === id)?.secret ?? ''
  }

  /** The rules as `<id> <conditions> <channels> <active signals>`. */
  async alertRules(environment: string): Promise<string[]> {
    const { body } = await this.get(`/observe/alerts?environment=${environment}`)
    const active = body.active as Record<string, string[]>
    return (body.rules as { id: string; conditions: { kind: string }[]; channels: string[] }[]).map(
      r =>
        `${r.id} ${r.conditions.map(c => c.kind).join(',')} ${r.channels.join(',')} [${(active[r.id] ?? []).join(',')}]`,
    )
  }

  /** Each replay as `<id> <chunks> <session>`, or the problem. */
  async replays(query: string): Promise<string[]> {
    const { status, body } = await this.get(`/observe/replays?${query}`)
    if (status !== 200) return [`${status} ${String(body.code)}`]
    return (body.replays as { replayId: string; chunks: number; sessionId: string }[]).map(
      r => `${r.replayId} ${r.chunks} ${r.sessionId}`,
    )
  }

  /**
   * The replay list as `<matched> of <total>` and one line for each replay:
   * `<id> p<page> <entry URL> <device> e<errors> f<failed> r<rage> d<dead> c<console>`.
   */
  async replayList(query: string): Promise<string[]> {
    const { status, body } = await this.get(`/observe/replays?${query}`)
    if (status !== 200) return [`${status} ${String(body.code)}: ${String(body.title)}`]
    const rows = body.replays as {
      replayId: string
      pageLoad: number
      entryUrl: string
      device: string
      errors: number
      failedRequests: number
      rageClicks: number
      deadClicks: number
      consoleErrors: number
    }[]
    return [
      `${String(body.matched)} of ${String(body.total)} (${String(body.sessions)} sessions)`,
      ...rows.map(
        r =>
          `${r.replayId} p${r.pageLoad} ${r.entryUrl} ${r.device} e${r.errors} f${r.failedRequests} r${r.rageClicks} d${r.deadClicks} c${r.consoleErrors}`,
      ),
    ]
  }

  /** The metadata of a replay as one line: the session, the page loads, the gaps and the size. */
  async replayMeta(id: string, environment: string): Promise<string> {
    const { status, body } = await this.get(`/observe/replays/${id}?environment=${environment}`)
    if (status !== 200) return `${status} ${String(body.code)}`
    const meta = body.meta as {
      sessionId: string
      pageLoad: number
      pageLoads: { replayId: string; pageLoad: number }[]
      userId: string
      device: string
      release: string
    }
    const loads = meta.pageLoads.map(p => `${p.pageLoad}:${p.replayId}`).join(' ')
    const gaps = (body.gaps as { from: number; to: number }[]).map(
      g =>
        `${new Date(g.from).toISOString().slice(11, 19)}-${new Date(g.to).toISOString().slice(11, 19)}`,
    )
    return `${meta.sessionId || '-'} p${meta.pageLoad} [${loads}] ${meta.userId || '-'} ${meta.device || '-'} ${meta.release || '-'} missing=[${String(body.missing)}] gaps=[${gaps.join(' ')}] truncated=${String(body.truncated)}`
  }

  /** The kept traces of a replay, or the problem. */
  async replayTraces(id: string, environment: string): Promise<string[]> {
    const { status, body } = await this.get(
      `/observe/replays/${id}/traces?environment=${environment}`,
    )
    if (status !== 200) return [`${status} ${String(body.code)}`]
    return body.traces as string[]
  }

  /** The errors of a replay: each as its fields, the first frame and the code, as lines. */
  async replayErrors(id: string, environment: string): Promise<string[]> {
    const { status, body } = await this.get(
      `/observe/replays/${id}/errors?environment=${environment}`,
    )
    if (status !== 200) return [`${status} ${String(body.code)}`]
    return (
      body.errors as {
        time: string
        type: string
        message: string
        release: string
        issueEvents: number
        frames: { function: string; file: string; line: number; column: number }[]
        code: { file: string; start: number; hit: number; lines: string[] } | null
      }[]
    ).flatMap(e => [
      `${e.time} ${e.type}: ${e.message} ${e.release} events=${e.issueEvents}`,
      ...e.frames.map(f => `at ${f.function} ${f.file}:${f.line}:${f.column}`),
      e.code
        ? `code ${e.code.file} ${e.code.start}-${e.code.start + e.code.lines.length - 1} hit ${e.code.hit}: ${e.code.lines[e.code.hit - e.code.start]}`
        : 'no code',
    ])
  }

  /** The events of a replay as `<type>@<timestamp>`, or the problem. */
  async replayEvents(id: string, environment: string): Promise<string[]> {
    const { status, body } = await this.get(`/observe/replays/${id}?environment=${environment}`)
    if (status !== 200) return [`${status} ${String(body.code)}`]
    return (body.events as { type: number; timestamp: number }[]).map(
      e => `${e.type}@${e.timestamp}`,
    )
  }

  /** Each model as `<provider> <model> <calls> <errors> <in> <out> <cost> <mean ms>`. */
  async ai(query: string): Promise<string[]> {
    const { status, body } = await this.get(`/observe/ai?${query}`)
    if (status !== 200) return [`${status} ${String(body.code)}`]
    return (
      body.models as {
        provider: string
        model: string
        calls: number
        errors: number
        inputTokens: number
        outputTokens: number
        costUsd: number
        meanDurationNs: number
      }[]
    ).map(
      m =>
        `${m.provider} ${m.model} ${m.calls} ${m.errors} ${m.inputTokens} ${m.outputTokens} ${m.costUsd.toFixed(5)} ${m.meanDurationNs / 1e6}`,
    )
  }

  /** Each issue as `<fingerprint 1st char> <state> <type> <message> <count> <releases>`. */
  async issues(query: string): Promise<string[]> {
    const { status, body } = await this.get(`/observe/issues?${query}`)
    if (status !== 200) return [`${status} ${String(body.code)}`]
    return (
      body.issues as {
        fingerprint: string
        state: string
        type: string
        message: string
        count: number
        releases: { release: string }[]
      }[]
    ).map(
      i =>
        `${i.fingerprint[0]} ${i.state} ${i.type} ${i.message} ${i.count} ${i.releases.map(r => r.release).join(',')}`,
    )
  }

  /**
   * The users and the hours of each issue (WI-4 of the console API data PRD), as
   * `<fingerprint 1 char> <users or -> <count of each hour, or none>`.
   */
  async issueUsers(query: string): Promise<string[]> {
    const { status, body } = await this.get(`/observe/issues?${query}`)
    if (status !== 200) return [`${status} ${String(body.code)}`]
    return (
      body.issues as {
        fingerprint: string
        users: number | null
        hours?: { bucket: number; count: number }[] | null
      }[]
    ).map(
      i =>
        `${i.fingerprint[0]} ${i.users ?? '-'} ${i.hours === undefined ? 'none' : i.hours === null ? 'unknown' : `${new Date((i.hours[0]?.bucket ?? 0) * 1000).toISOString()} ${i.hours.map(h => h.count).join('')}`}`,
    )
  }

  /** An issue page: the state, and each event with its stack, breadcrumbs and trace. */
  async issue(query: string) {
    const { status, body } = await this.get(`/observe/issues/${ISSUE}?${query}`)
    if (status !== 200) return `${status} ${String(body.code)}`
    const { issue, events } = body as {
      issue: {
        state: string
        status: { state: string; release?: string } | null
        browsers: { browser: string; count: number }[]
      }
      events: {
        timestamp: string
        release: string
        path: string
        message: string
        stack: string
        breadcrumbs: string[]
        traceId: string
        replayId: string
        userId: string
        browser: string
      }[]
    }
    return {
      state: issue.state,
      release: issue.status?.release ?? null,
      browsers: issue.browsers.map(b => `${b.browser} ${b.count}`),
      events: events.map(e => ({
        at: e.timestamp.slice(0, 19),
        release: e.release,
        path: e.path,
        message: e.message,
        stack: e.stack.split('\n'),
        breadcrumbs: e.breadcrumbs,
        traceId: e.traceId,
        replayId: e.replayId,
        userId: e.userId,
        browser: e.browser,
      })),
    }
  }

  /**
   * The browser shares of the issue as `<browser> <count>`, then each event as
   * `<message> <browser or ->` (FR-6 of the console API data PRD).
   */
  async issueEventBrowsers(query: string): Promise<string[]> {
    const page = await this.issue(query)
    if (typeof page === 'string') return [page]
    return [...page.browsers, ...page.events.map(e => `${e.message} ${e.browser || '-'}`)]
  }

  /** The stack lines of the newest event of the issue. */
  async newestStack(query: string): Promise<string[]> {
    const page = (await this.issue(`${query}&limit=1`)) as { events: { stack: string[] }[] }
    return page.events[0]?.stack ?? []
  }

  /** The state of the issue and the release of its status: `resolved 1.2`. */
  async issueState(query: string): Promise<string> {
    const page = (await this.issue(query)) as { state: string; release: string | null }
    return `${page.state} ${page.release ?? '-'}`
  }

  /** The releases with source maps as `<release> <files>`. */
  async releases(environment: string): Promise<string[]> {
    const { status, body } = await this.get(`/observe/releases?environment=${environment}`)
    if (status !== 200) return [`${status} ${String(body.code)}`]
    return (body.releases as { release: string; files: string[] }[]).map(
      r => `${r.release} ${r.files.join(',')}`,
    )
  }

  /**
   * The code metadata of a release (`GET /observe/releases/:release`), one line for each service:
   * `<service> <repository> <commit> <path maps>`, or the problem.
   */
  async releaseCode(environment: string, release: string): Promise<string[]> {
    const { status, body } = await this.get(
      `/observe/releases/${encodeURIComponent(release)}?environment=${environment}`,
    )
    if (status !== 200) return [`${status} ${String(body.code)}`]
    return (
      body.services as {
        service: string
        repositoryUrl?: string
        commit?: string
        pathMaps: { from: string; to: string }[]
      }[]
    ).map(s =>
      [
        s.service,
        s.repositoryUrl ?? '-',
        s.commit ?? '-',
        s.pathMaps.map(m => `${m.from}=${m.to}`).join(',') || '-',
      ].join(' '),
    )
  }

  /** All code metadata (`GET /observe/code/releases`): `<release> <service> <commit>` lines. */
  async releaseCodes(environment: string): Promise<string[]> {
    const { status, body } = await this.get(`/observe/code/releases?environment=${environment}`)
    if (status !== 200) return [`${status} ${String(body.code)}`]
    return (body.releases as { release: string; service: string; commit?: string }[]).map(
      r => `${r.release} ${r.service} ${r.commit ?? '-'}`,
    )
  }

  /**
   * `GET /observe/code`: with no file, one line for each file as `<file> <service> s<spans>
   * e<errors> l<logs>`. With a file, `file <file> <service>` and one line for each line as
   * `<line> <function> s<spans> p<p95> e<errors> [<issue first chars>] <logs> t<trace 4 chars>
   * c<context start-hit>` (`-` for none). A problem is `<status> <code>: <title>`.
   */
  async code(query: string): Promise<string[]> {
    const { status, body } = await this.get(`/observe/code?${query}`)
    if (status !== 200) return [`${status} ${String(body.code)}: ${String(body.title)}`]
    if (body.files) {
      return (
        body.files as {
          file: string
          service: string
          spans: number
          errors: number
          logs: number
        }[]
      ).map(f => `${f.file} ${f.service} s${f.spans} e${f.errors} l${f.logs}`)
    }
    const lines = body.lines as {
      line: number
      function: string
      spans: number
      p95Ms: number
      errors: number
      issues: string[]
      logs: Record<string, number>
      newestTraceId?: string
      context?: { start: number; hit: number }
    }[]
    return [
      `file ${String(body.file)} ${String(body.service)}`,
      ...lines.map(l =>
        [
          l.line,
          l.function,
          `s${l.spans}`,
          `p${l.p95Ms}`,
          `e${l.errors}`,
          `[${l.issues.map(i => i[0]).join(',')}]`,
          JSON.stringify(l.logs),
          `t${l.newestTraceId?.slice(0, 4) ?? '-'}`,
          `c${l.context ? `${l.context.start}-${l.context.hit}` : '-'}`,
        ].join(' '),
      ),
    ]
  }

  /**
   * The code links of a trace: `truncated`, `codeHosts`, the releases, the number of spans, and
   * the code origin of each span with code as `<span name> <file>:<line>:<column> <function>`.
   */
  async traceCode(environment: string, traceId: string) {
    const { status, body } = await this.get(`/observe/traces/${traceId}?environment=${environment}`)
    if (status !== 200) return `${status} ${String(body.code)}`
    const spans = body.spans as { name: string; attributes?: Record<string, string> }[]
    return {
      truncated: body.truncated,
      codeHosts: body.codeHosts,
      releases: body.releases,
      spans: spans.length,
      last: spans.at(-1)?.name,
      code: spans
        .filter(s => s.attributes?.['code.file.path'])
        .map(s => {
          const a = s.attributes!
          return `${s.name} ${a['code.file.path']}:${a['code.line.number']}:${a['code.column.number'] ?? '-'} ${a['code.function.name']}`
        }),
    }
  }

  /**
   * The events of an issue with their code: for each event, `<type> <release code JSON>`, its
   * frames as `frame <function> <file>:<line> <app or lib> <context start-hit or ->`, and its
   * causes as `cause <service> <type> <message> <span> <fingerprint 1st char> <first frame>`.
   */
  async issueCode(fingerprint: string, query: string): Promise<string[]> {
    const { status, body } = await this.get(`/observe/issues/${fingerprint}?${query}`)
    if (status !== 200) return [`${status} ${String(body.code)}`]
    interface Frame {
      function?: string
      file?: string
      line?: number
      inApp: boolean
      context?: { start: number; hit: number }
    }
    const frame = (f: Frame | undefined) =>
      f
        ? `${f.function ?? '-'} ${f.file ?? '-'}:${f.line ?? '-'} ${f.inApp ? 'app' : 'lib'} ${f.context ? `${f.context.start}-${f.context.hit}` : '-'}`
        : '-'
    const events = body.events as {
      type: string
      stack: string
      releaseCode: unknown
      frames: Frame[]
      causes: {
        service: string
        type: string
        message: string
        spanId: string
        fingerprint: string
        frames: Frame[]
      }[]
    }[]
    return events.flatMap(e => [
      `${e.type} ${JSON.stringify(e.releaseCode)} stack=${e.stack.split('\n').length}`,
      ...e.frames.map(f => `frame ${frame(f)}`),
      ...e.causes.map(
        c =>
          `cause ${c.service} ${c.type} ${c.message} ${c.spanId} ${c.fingerprint[0]} ${frame(c.frames[0])}`,
      ),
    ])
  }

  /**
   * The code metadata of the causes of the first event of an issue, as `<service> <release>
   * <release code JSON>`, and the `codeHosts` of the response.
   */
  async causeCode(fingerprint: string, query: string): Promise<string[]> {
    const { body } = await this.get(`/observe/issues/${fingerprint}?${query}`)
    const events = body.events as {
      causes: { service: string; release: string; releaseCode: unknown }[]
    }[]
    return [
      ...(events[0]?.causes ?? []).map(
        c => `${c.service} ${c.release} ${JSON.stringify(c.releaseCode)}`,
      ),
      `codeHosts ${JSON.stringify(body.codeHosts)}`,
    ]
  }

  /** The `observe` field of `GET /capabilities`. */
  async observeCapability(): Promise<unknown> {
    return (await this.get('/capabilities')).body.observe
  }

  /** Each span of a trace as `<name> <status> <duration ns>`. */
  async spans(path: string): Promise<string[]> {
    const spans = (await this.get(path)).body.spans as {
      name: string
      statusCode: string
      durationNs: number
    }[]
    return spans.map(s => `${s.name} ${s.statusCode} ${s.durationNs}`)
  }

  /** Each log record as `<severity> <body>`. */
  async logs(path: string): Promise<string[]> {
    const logs = (await this.get(path)).body.logs as { severityText: string; body: string }[]
    return logs.map(l => `${l.severityText} ${l.body}`)
  }
}
Harness({ host: testId('benchdog-observe-api') as Selector })(
  ObserveApiHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)

const RANGE = 'from=2026-12-03T00:00:00Z&to=2026-12-04T00:00:00Z'
const ISSUE_RANGE = 'from=2026-12-02T00:00:00Z&to=2026-12-03T00:00:00Z'
const TRACE = '0af7651916cd43dd8448eb211c80319c'

/**
 * The contract of the Observe query routes. `makeHost(true)` gives a host with the admin API
 * contract fixture, an Observe store that has {@link OBSERVE_FIXTURE}, and an empty Observe
 * config store. `makeHost(false)` gives a host with neither.
 */
export function observeApiContract(
  name: string,
  makeHost: (observe: boolean) => Promise<Host>,
): void {
  const withHost =
    (observe: boolean, test: (host: Host) => Promise<void>) => async (): Promise<void> => {
      const host = await makeHost(observe)
      try {
        await test(host)
      } finally {
        await host.close()
      }
    }
  const as = (host: Host, user: User) => ObserveApiHarness.create(host, user)

  describe(`${name}: Observe query API contract`, () => {
    it(
      'says in GET /capabilities if Observe is on',
      withHost(true, async host => {
        await as(host, 'val').observeCapability().should.equal(true)
      }),
    )

    it(
      'gives 404 for each query route, and observe false, with no Observe store',
      withHost(false, async host => {
        await as(host, 'val').observeCapability().should.equal(false)
        await as(host, 'val')
          .status(`/observe/events?environment=production&${RANGE}&interval=hour`)
          .should.equal('404 NOT_FOUND')
        await as(host, 'val')
          .status(`/observe/traces/${TRACE}?environment=production`)
          .should.equal('404 NOT_FOUND')
        await as(host, 'val')
          .status(`/observe/logs?environment=production&${RANGE}`)
          .should.equal('404 NOT_FOUND')
        await as(host, 'val')
          .status('/observe/config?environment=production')
          .should.equal('404 NOT_FOUND')
        await as(host, 'val')
          .status(`/observe/events/rejects?environment=production&${RANGE}`)
          .should.equal('404 NOT_FOUND')
        await as(host, 'val')
          .status(`/observe/traces?environment=production&${RANGE}`)
          .should.equal('404 NOT_FOUND')
        await as(host, 'val')
          .status(`/observe/ai?environment=production&${RANGE}`)
          .should.equal('404 NOT_FOUND')
        await as(host, 'val')
          .status(`/observe/exposures?environment=production&${RANGE}`)
          .should.equal('404 NOT_FOUND')
      }),
    )

    it(
      'counts the events for each hour',
      withHost(true, async host => {
        await as(host, 'val')
          .body(`/observe/events?environment=production&${RANGE}&interval=hour`)
          .should.eql({
            counts: [
              { name: 'checkout.completed', bucket: '2026-12-03T10:00:00.000Z', count: 2 },
              { name: 'cart.viewed', bucket: '2026-12-03T11:00:00.000Z', count: 1 },
            ],
          })
      }),
    )

    it(
      'counts one event name for each day',
      withHost(true, async host => {
        await as(host, 'val')
          .body(
            `/observe/events?environment=production&${RANGE}&interval=day&name=checkout.completed`,
          )
          .should.eql({
            counts: [{ name: 'checkout.completed', bucket: '2026-12-03T00:00:00.000Z', count: 2 }],
          })
      }),
    )

    // The console API data PRD, FR-1 and FR-2: GET /observe/exposures.
    it(
      'counts the exposures of each flag by hour',
      withHost(true, async host => {
        const api = as(host, 'val')
        const day = 'from=2026-12-05T00:00:00Z&to=2026-12-06T00:00:00Z'
        // The 6 exposures of EXPERIMENT_RECORDS, at 10:00 on 2026-12-05.
        const checkout = { total: 6, hours: [{ bucket: 1796464800, count: 6 }] }
        await api
          .body(`/observe/exposures?environment=production&${day}`)
          .should.eql({ any: true, flags: { checkout } })
        await api
          .body(`/observe/exposures?environment=production&${day}&flag=checkout`)
          .should.eql({ any: true, flags: { checkout } })
        // `any` is for the environment: a flag with no exposure is not in the response.
        await api
          .body(`/observe/exposures?environment=production&${day}&flag=search`)
          .should.eql({ any: true, flags: {} })
        await api
          .body(`/observe/exposures?environment=development&${day}`)
          .should.eql({ any: false, flags: {} })
        await api
          .status(
            '/observe/exposures?environment=production&from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z',
          )
          .should.equal('200')
        await api
          .status(
            '/observe/exposures?environment=production&from=2026-12-01T00:00:00Z&to=2026-12-09T00:00:00Z',
          )
          .should.equal('422 INVALID')
        await api.status('/observe/exposures?environment=production').should.equal('422 INVALID')
      }),
    )

    // The console API data PRD, FR-3: GET /observe/events?users=true.
    it(
      'counts the users of each event name',
      withHost(true, async host => {
        const api = as(host, 'val')
        const day = 'from=2026-12-05T00:00:00Z&to=2026-12-06T00:00:00Z'
        await api
          .body(`/observe/events?environment=production&${day}&interval=day&users=true`)
          .should.eql({
            counts: [
              { name: 'error.shown', bucket: '2026-12-05T00:00:00.000Z', count: 3 },
              { name: 'feature_flag.evaluation', bucket: '2026-12-05T00:00:00.000Z', count: 6 },
              { name: 'page.opened', bucket: '2026-12-05T00:00:00.000Z', count: 1 },
              { name: 'purchase', bucket: '2026-12-05T00:00:00.000Z', count: 6 },
              { name: 'signup.completed', bucket: '2026-12-05T00:00:00.000Z', count: 1 },
            ],
            users: {
              'error.shown': 3,
              'feature_flag.evaluation': 6,
              'page.opened': 1,
              purchase: 6,
              'signup.completed': 1,
            },
          })
        // The events of 2026-12-03 have no user.id and no benchdog.anonymous_id.
        await api
          .body(`/observe/events?environment=production&${RANGE}&interval=day&users=true`)
          .should.eql({
            counts: [
              { name: 'cart.viewed', bucket: '2026-12-03T00:00:00.000Z', count: 1 },
              { name: 'checkout.completed', bucket: '2026-12-03T00:00:00.000Z', count: 2 },
            ],
            users: { 'cart.viewed': null, 'checkout.completed': null },
          })
        // Without users=true, the response is the same as before, and a long range is valid.
        const week = 'from=2026-12-01T00:00:00Z&to=2026-12-09T00:00:00Z'
        await api
          .status(`/observe/events?environment=production&${week}&interval=day`)
          .should.equal('200')
        await api
          .status(`/observe/events?environment=production&${week}&interval=day&users=true`)
          .should.equal('422 INVALID')
      }),
    )

    it(
      'gives the spans of a trace, and 404 for an unknown trace',
      withHost(true, async host => {
        await as(host, 'val')
          .spans(`/observe/traces/${TRACE}?environment=production`)
          .should.eql(['POST /checkout Error 250000000'])
        await as(host, 'val')
          .status(`/observe/traces/${'f'.repeat(32)}?environment=production`)
          .should.equal('404 NOT_FOUND')
      }),
    )

    const CODE_RANGE = 'from=2026-12-04T00:00:00Z&to=2026-12-05T00:00:00Z'

    it(
      'lists the files with telemetry for the Code page, with filters',
      withHost(true, async host => {
        const api = as(host, 'val')
        const query = `environment=production&${CODE_RANGE}`
        await api
          .code(query)
          .should.eql([
            `${PAY} shop-api s1 e1 l1`,
            'app/controllers/orders_controller.rb shop-api s1 e0 l0',
            'https://shop.example/assets/app-3f9a2c1d.js shop-web s1 e0 l0',
          ])
        await api
          .code(`${query}&service=shop-web`)
          .should.eql(['https://shop.example/assets/app-3f9a2c1d.js shop-web s1 e0 l0'])
        await api
          .code(`${query}&release=1.2`)
          .should.eql([
            `${PAY} shop-api s1 e1 l1`,
            'app/controllers/orders_controller.rb shop-api s1 e0 l0',
          ])
        await api.code(`environment=development&${CODE_RANGE}`).should.eql([])
        await api.status('/observe/code?environment=production&days=14').should.equal('200')
      }),
    )

    it(
      'gives the lines of a file, or of one line, with the issues and the context lines',
      withHost(true, async host => {
        const api = as(host, 'val')
        const query = `environment=production&${CODE_RANGE}`
        const lines = [
          '18 PaymentService#charge s1 p600 e0 [] {} t7bf9 c-',
          '26 PaymentService#charge s0 p0 e0 [] {"WARN":1} t7bf9 c-',
          '27 PaymentService#charge s0 p0 e1 [2] {} t7bf9 c24-27',
        ]
        await api.code(`${query}&file=${PAY}`).should.eql([`file ${PAY} shop-api`, ...lines])
        await api
          .code(`${query}&file=services/payment_service.rb`)
          .should.eql(['file services/payment_service.rb shop-api', ...lines])
        await api
          .code(`${query}&file=${PAY}&line=27`)
          .should.eql([`file ${PAY} shop-api`, lines[2]])
        await api.code(`${query}&file=app/none.rb`).should.eql(['file app/none.rb '])
      }),
    )

    it(
      'refuses a code query that is not valid, and needs the viewer role',
      withHost(true, async host => {
        const api = as(host, 'val')
        await api
          .code('environment=production&days=2')
          .should.eql(['422 INVALID: "days" must be 1, 7 or 14'])
        await api
          .code(`environment=production&file=${PAY}&line=0`)
          .should.eql(['422 INVALID: "line" must be a whole number of 1 or more'])
        await api
          .code(`environment=production&file=${PAY}&line=2.5`)
          .should.eql(['422 INVALID: "line" must be a whole number of 1 or more'])
        await api
          .code('environment=production&line=3')
          .should.eql(['422 INVALID: "line" needs "file"'])
        await as(host, 'amy')
          .status('/observe/code?environment=production')
          .should.equal('403 FORBIDDEN')
        await as(host, null)
          .status('/observe/code?environment=production')
          .should.equal('401 UNAUTHENTICATED')
      }),
    )

    it(
      'gives 404 for the code route with no Observe store',
      withHost(false, async host => {
        await as(host, 'val')
          .status('/observe/code?environment=production')
          .should.equal('404 NOT_FOUND')
      }),
    )

    it(
      'finds log records by span, code file and code line',
      withHost(true, async host => {
        const api = as(host, 'val')
        const path = `/observe/logs?environment=production&${CODE_RANGE}`
        await api.logs(`${path}&codeFile=${PAY}&codeLine=26`).should.eql(['WARN Card declined'])
        await api
          .logs(`${path}&codeFile=${PAY}&codeLine=27`)
          .should.eql(['ERROR PaymentDeclined: card_declined'])
        await api
          .logs(`${path}&spanId=a200000000000002`)
          .should.eql(['ERROR PaymentDeclined: card_declined', 'WARN Card declined'])
        await api.status(`${path}&codeLine=0`).should.equal('422 INVALID')
      }),
    )

    it(
      'gives the code metadata of the releases of a trace: a stored value wins over the spans',
      withHost(true, async host => {
        const api = as(host, 'val')
        const fromSpans = {
          'shop-api@1.2': {
            repositoryUrl: 'https://github.com/alder/shop',
            commit: COMMIT,
            pathMaps: [],
          },
        }
        await api.traceCode('production', CODE_TRACE).should.eql({
          truncated: false,
          codeHosts: {},
          releases: fromSpans,
          spans: 3,
          last: 'PaymentService.charge',
          code: [
            'POST /orders https://shop.example/assets/app-3f9a2c1d.js:1:101 a',
            'POST /orders app/controllers/orders_controller.rb:12:- OrdersController#create',
            'PaymentService.charge app/services/payment_service.rb:18:- PaymentService#charge',
          ],
        })
        await as(host, 'alice')
          .put('/observe/releases/1.2', {
            environment: 'production',
            service: 'shop-api',
            commit: 'abcdef1',
            pathMaps: [{ from: '/app/', to: 'api/' }],
            reason: 'Link api frames',
          })
          .should.equal('200')
        await as(host, 'alice')
          .put('/observe/releases/1.1/sourcemaps', {
            environment: 'production',
            file: 'assets/app-3f9a2c1d.js',
            map: CHECKOUT_MAP,
            reason: 'Release 1.1',
          })
          .should.equal('204')
        await api.traceCode('production', CODE_TRACE).should.eql({
          truncated: false,
          codeHosts: {},
          releases: {
            'shop-api@1.2': {
              repositoryUrl: 'https://github.com/alder/shop',
              commit: 'abcdef1',
              pathMaps: [{ from: '/app/', to: 'api/' }],
            },
          },
          spans: 3,
          last: 'PaymentService.charge',
          code: [
            // The source map of the release maps the code origin of the browser span.
            'POST /orders app/checkout/checkout.ts:10:3 placeOrder',
            'POST /orders app/controllers/orders_controller.rb:12:- OrdersController#create',
            'PaymentService.charge app/services/payment_service.rb:18:- PaymentService#charge',
          ],
        })
      }),
    )

    it(
      'gives the first 20,000 spans of a larger trace, and says that it is truncated',
      withHost(true, async host => {
        await as(host, 'val').traceCode('regulated', LARGE_TRACE).should.eql({
          truncated: true,
          codeHosts: {},
          releases: {},
          spans: 20_000,
          last: 'span 19999',
          code: [],
        })
      }),
    )

    it(
      'gives the frames of each issue event, its release code, and the causes in other services',
      withHost(true, async host => {
        const api = as(host, 'val')
        const query = `environment=production&${CODE_RANGE}`
        const cause =
          'cause shop-api PaymentDeclined card_declined a200000000000002 2 PaymentService#charge app/services/payment_service.rb:27 app 24-27'
        await api
          .issueCode(BROWSER_ISSUE, query)
          .should.eql([
            'CardError null stack=3',
            'frame a assets/app-3f9a2c1d.js:1 app -',
            'frame b assets/vendor.js:2 app -',
            cause,
          ])
        await api
          .issueCode(BACKEND_ISSUE, query)
          .should.eql([
            `PaymentDeclined {"repositoryUrl":"https://github.com/alder/shop","commit":"${COMMIT}","pathMaps":[]} stack=1`,
            'frame PaymentService#charge app/services/payment_service.rb:27 app 24-27',
            'frame call /usr/lib/ruby/gems/3.3.0/gems/stripe-12/lib/x.rb:9 lib -',
            'cause shop-web CardError declined a100000000000001 1 a assets/app-3f9a2c1d.js:1 app -',
          ])
        // A cause has the code metadata of its own service, so its frames link (FR-16).
        await api
          .causeCode(BROWSER_ISSUE, query)
          .should.eql([
            `shop-api 1.2 {"repositoryUrl":"https://github.com/alder/shop","commit":"${COMMIT}","pathMaps":[]}`,
            'codeHosts {}',
          ])
        await as(host, 'alice')
          .put('/observe/releases/1.1/sourcemaps', {
            environment: 'production',
            file: 'assets/app-3f9a2c1d.js',
            map: CHECKOUT_MAP,
            reason: 'Release 1.1',
          })
          .should.equal('204')
        await api
          .issueCode(BROWSER_ISSUE, query)
          .should.eql([
            'CardError null stack=3',
            'frame placeOrder app/checkout/checkout.ts:10 app 7-10',
            'frame b assets/vendor.js:2 app -',
            cause,
          ])
      }),
    )

    it(
      'finds the traces by span name, errors and duration, newest first',
      withHost(true, async host => {
        const api = as(host, 'val')
        const query = `environment=production&${RANGE}`
        await api
          .traces(query)
          .should.eql(['4af7 chat gpt-4o 1 0 400', '0af7 POST /checkout 1 1 250'])
        await api.traces(`${query}&errors=true`).should.eql(['0af7 POST /checkout 1 1 250'])
        await api.traces(`${query}&name=CHAT`).should.eql(['4af7 chat gpt-4o 1 0 400'])
        await api.traces(`${query}&minDurationMs=300`).should.eql(['4af7 chat gpt-4o 1 0 400'])
        await api.traces(`${query}&service=shop&limit=1`).should.eql(['4af7 chat gpt-4o 1 0 400'])
        await api.traces(`${query}&limit=0`).should.eql(['422 INVALID'])
        await api.traces(`${query}&minDurationMs=-1`).should.eql(['422 INVALID'])
        await api.traces(`environment=development&${RANGE}`).should.eql([])
      }),
    )

    it(
      'gives the traces list with the time by service and the facets of the same search',
      withHost(true, async host => {
        const api = as(host, 'val')
        const query = `environment=production&${RANGE}`
        await api
          .traceList(`${query}&limit=1`)
          .should.eql([
            '4af7 chat gpt-4o 1 s1 shop:400',
            'facets shop:2 ok1 error1  d250,400 p250/400/400',
          ])
        await api
          .traceList(`${query}&maxDurationMs=300`)
          .should.eql([
            '0af7 POST /checkout 1 s1 shop:250',
            'facets shop:1 ok0 error1  d250 p250/250/250',
          ])
        await api
          .traceList(`${query}&minDurationMs=250&maxDurationMs=250`)
          .should.eql([
            '0af7 POST /checkout 1 s1 shop:250',
            'facets shop:1 ok0 error1  d250 p250/250/250',
          ])
        const code = `environment=production&from=2026-12-04T00:00:00Z&to=2026-12-05T00:00:00Z`
        const orders = [
          '7bf9 POST /orders 3 s2 shop-api:1300,shop-web:900',
          'facets shop-api:1,shop-web:1 ok0 error1 1.1:1,1.2:1 d900 p900/900/900',
        ]
        await api.traceList(code).should.eql(orders)
        // The release of a span of the trace: the browser span of shop-web is 1.1.
        await api.traceList(`${code}&release=1.1&service=shop-api`).should.eql(orders)
        await api.traceList(`${code}&release=1.0`).should.eql(['facets  ok0 error0  d p0/0/0'])
        // The console API data PRD, FR-4: the traces of the same search by hour.
        await api.traceHours(query).should.eql(['2026-12-03T10:00:00.000Z 2 1'])
        await api
          .traceHours(`${query}&maxDurationMs=300`)
          .should.eql(['2026-12-03T10:00:00.000Z 1 1'])
        await api
          .traceHours(`${code}&release=1.1&service=shop-api`)
          .should.eql(['2026-12-04T10:00:00.000Z 1 1'])
        await api.traceHours(`${code}&release=1.0`).should.eql([])
        // A range of more than 7 days keeps the list, with no hours (NFR-2).
        await api
          .traceHours('environment=production&from=2026-11-26T00:00:00Z&to=2026-12-04T00:00:00Z')
          .should.eql([])
        await api
          .traceList(`${query}&maxDurationMs=-1`)
          .should.eql(['422 INVALID: "maxDurationMs" must be a number of 0 or more'])
        await api
          .traceList(`${query}&maxDurationMs=soon`)
          .should.eql(['422 INVALID: "maxDurationMs" must be a number of 0 or more'])
        await api
          .traceList(`${query}&minDurationMs=500&maxDurationMs=100`)
          .should.eql(['422 INVALID: "minDurationMs" must not be more than "maxDurationMs"'])
        await api
          .traceList(`${query}&release=`)
          .should.eql(['422 INVALID: "release" must have 1 to 200 characters'])
        await api
          .traceList(`${query}&release=${'9'.repeat(201)}`)
          .should.eql(['422 INVALID: "release" must have 1 to 200 characters'])
      }),
    )

    it(
      'lists the session replays, and gives the events of one in order',
      withHost(true, async host => {
        const api = as(host, 'val')
        await api.replays(`environment=production&${RANGE}`).should.eql(['replay-1 3 session-1'])
        await api.replays(`environment=development&${RANGE}`).should.eql([])
        await api.replayEvents('replay-1', 'production').should.eql(['4@0', '2@1', '3@2'])
        await api.replayEvents('replay-1', 'development').should.eql(['404 NOT_FOUND'])
        await api
          .body(`/observe/events?environment=production&${RANGE}&interval=day&name=benchdog.replay`)
          .should.eql({ counts: [] })
      }),
    )

    it(
      'lists the replays with their summary, filters them, and counts the matches',
      withHost(true, async host => {
        const api = as(host, 'val')
        const range = 'environment=development&from=2026-12-05T00:00:00Z&to=2026-12-06T00:00:00Z'
        await api
          .replayList(range)
          .should.eql([
            '2 of 2 (1 sessions)',
            'replay-checkout p2 https://shop.example/checkout Chrome 131 · macOS e1 f1 r0 d0 c2',
            'replay-product p1 https://shop.example/products/oak-desk Chrome 131 · macOS e0 f0 r0 d0 c0',
          ])
        await api
          .replayList(`${range}&signal=error`)
          .should.eql([
            '1 of 2 (1 sessions)',
            'replay-checkout p2 https://shop.example/checkout Chrome 131 · macOS e1 f1 r0 d0 c2',
          ])
        await api
          .replayList(`${range}&signal=error&signal=rage`)
          .should.eql(['0 of 2 (1 sessions)'])
        await api
          .replayList(`${range}&q=OAK-DESK`)
          .should.eql([
            '1 of 2 (1 sessions)',
            'replay-product p1 https://shop.example/products/oak-desk Chrome 131 · macOS e0 f0 r0 d0 c0',
          ])
        await api
          .replayList(`${range}&minDurationMs=10000`)
          .should.eql([
            '1 of 2 (1 sessions)',
            'replay-checkout p2 https://shop.example/checkout Chrome 131 · macOS e1 f1 r0 d0 c2',
          ])
        await api.status('/observe/replays?environment=development&days=30').should.equal('200')
        await api
          .replayList('environment=development&days=2')
          .should.eql(['422 INVALID: "days" must be 1, 7 or 30'])
        await api
          .replayList(`${range}&signal=slow`)
          .should.eql(['422 INVALID: "signal" must be error, failed, rage or dead'])
        await api
          .replayList(`${range}&minDurationMs=-1`)
          .should.eql(['422 INVALID: "minDurationMs" must be a whole number of 0 or more'])
      }),
    )

    it(
      'gives the metadata of a replay with the page loads of its session and the missing chunks',
      withHost(true, async host => {
        const api = as(host, 'val')
        await api
          .replayMeta('replay-checkout', 'development')
          .should.equal(
            's-81c2 p2 [1:replay-product 2:replay-checkout] user:1042 Chrome 131 · macOS 2026.12.4 missing=[1] gaps=[10:01:00-10:01:10] truncated=false',
          )
        await api
          .replayMeta('replay-1', 'production')
          .should.equal('session-1 p0 [0:replay-1] - - - missing=[] gaps=[] truncated=false')
      }),
    )

    it(
      'gives the errors of a replay with the frames and the code of the source map',
      withHost(true, async host => {
        await as(host, 'val')
          .replayErrors('replay-checkout', 'development')
          .should.eql([
            '2026-12-05T10:01:05.000Z CardError: Your card was declined. 2026.12.4 events=1',
            'at a assets/app-3f9a2c1d.js:1:101',
            'no code',
          ])
        await as(host, 'alice')
          .put('/observe/releases/2026.12.4/sourcemaps', {
            environment: 'development',
            file: 'assets/app-3f9a2c1d.js',
            map: CHECKOUT_MAP,
            reason: 'Release 2026.12.4',
          })
          .should.equal('204')
        await as(host, 'val')
          .replayErrors('replay-checkout', 'development')
          .should.eql([
            '2026-12-05T10:01:05.000Z CardError: Your card was declined. 2026.12.4 events=1',
            'at placeOrder app/checkout/checkout.ts:10:3',
            "code app/checkout/checkout.ts 7-11 hit 10:   if (!res.ok) throw new CardError('declined')",
          ])
        await as(host, 'val').replayErrors('replay-product', 'development').should.eql([])
        await as(host, 'val')
          .replayTraces('replay-checkout', 'development')
          .should.eql(['4bf92f3577b34da6a3ce929d0e0e4736'])
        await as(host, 'val').replayTraces('replay-product', 'development').should.eql([])
        await as(host, 'val').replayTraces('nope', 'development').should.eql(['404 NOT_FOUND'])
        await as(host, 'val').replayErrors('nope', 'development').should.eql(['404 NOT_FOUND'])
      }),
    )

    it(
      'keeps the alert channels and rules with audit, and shows the targets to admins only',
      withHost(true, async host => {
        const receiver = await AlertReceiverHarness.start()
        try {
          const env = 'production'
          const channel = (id: string, channel: unknown, user: User = 'alice') =>
            as(host, user).put(`/observe/alerts/channels/${id}`, {
              environment: env,
              channel,
              reason: 'On call',
            })
          const hook = { name: 'Ops hook', kind: 'webhook', target: `${receiver.url}/hook` }
          await channel('ops', hook, 'val').should.match(/^403 FORBIDDEN: /)
          await channel('ops', hook).should.equal('200')
          await channel('mail', {
            name: 'Ops mail',
            kind: 'email',
            target: 'ops@shop.example',
          }).should.equal('200')
          await channel('chat', { name: 'Chat', kind: 'slack', target: 'not a url' }).should.equal(
            '422 INVALID: The target of a slack channel is an http or https URL',
          )
          const rule = {
            name: 'Checkout errors',
            conditions: [{ kind: 'issue.new' }, { kind: 'errors', threshold: 1 }],
            windowMinutes: 1440,
            channels: ['ops', 'mail'],
            enabled: true,
          }
          const putRule = (id: string, body: unknown, user: User = 'alice') =>
            as(host, user).put(`/observe/alerts/rules/${id}`, {
              environment: env,
              rule: body,
              reason: 'Watch checkout',
            })
          await putRule('errors', rule, 'eve').should.match(/^403 FORBIDDEN: /)
          await putRule('errors', { ...rule, channels: ['nope'] }).should.equal(
            '422 INVALID: No channel "nope"',
          )
          await putRule('errors', {
            ...rule,
            conditions: [{ kind: 'latency', thresholdMs: -1 }],
          }).should.equal('422 INVALID: A latency condition needs thresholdMs of 0 or more')
          await putRule('errors', rule).should.equal('200')

          const port = receiver.url.replace('http://', '')
          await as(host, 'val')
            .channels(env)
            .should.eql([`ops webhook ${port}/**** none`, 'mail email ****@shop.example none'])
          await as(host, 'alice')
            .channels(env)
            .should.eql([
              `ops webhook ${receiver.url}/hook 64 hex`,
              'mail email ops@shop.example none',
            ])
          await as(host, 'val').alertRules(env).should.eql(['errors issue.new,errors ops,mail []'])
          await as(host, 'val')
            .configAudit(env)
            .should.eql([
              '1 observe.alert.channel alice On call',
              '2 observe.alert.channel alice On call',
              '3 observe.alert.rule alice Watch checkout',
            ])
        } finally {
          await receiver.close()
        }
      }),
    )

    it(
      'sends a signed test alert from the channel form, and says when it fails',
      withHost(true, async host => {
        const receiver = await AlertReceiverHarness.start()
        try {
          const env = 'production'
          const hook = { name: 'Ops hook', kind: 'webhook', target: `${receiver.url}/hook` }
          await as(host, 'alice')
            .put('/observe/alerts/channels/ops', { environment: env, channel: hook, reason: 'x' })
            .should.equal('200')
          await as(host, 'alice')
            .postJson('/observe/alerts/test', { environment: env, channel: { ...hook, id: 'ops' } })
            .should.equal('204')
          await as(host, 'alice')
            .postJson('/observe/alerts/test', {
              environment: env,
              channel: { name: 'Chat', kind: 'slack', target: `${receiver.url}/slack` },
            })
            .should.equal('204')
          await receiver
            .posts()
            .should.eql([
              '/hook This is a test alert from the Benchdog dashboard.',
              '/slack Benchdog alert "Test" in production:\n- This is a test alert from the Benchdog dashboard.',
            ])
          const secret = await as(host, 'alice').channelSecret(env, 'ops')
          await receiver.signed('/hook', secret).should.eql([true])
          await as(host, 'alice')
            .testAlert(env, { name: 'Down', kind: 'webhook', target: 'http://127.0.0.1:1/down' })
            .should.equal('422 INVALID: The test alert failed')
        } finally {
          await receiver.close()
        }
      }),
    )

    it(
      'the check sends each new signal once to each channel of the rule, with audit',
      withHost(true, async host => {
        const receiver = await AlertReceiverHarness.start()
        try {
          const env = 'production'
          const admin = as(host, 'alice')
          await admin
            .put('/observe/alerts/channels/ops', {
              environment: env,
              channel: { name: 'Ops', kind: 'webhook', target: `${receiver.url}/hook` },
              reason: 'x',
            })
            .should.equal('200')
          await admin
            .put('/observe/alerts/channels/mail', {
              environment: env,
              channel: { name: 'Mail', kind: 'email', target: 'ops@shop.example' },
              reason: 'x',
            })
            .should.equal('200')
          await admin
            .put('/observe/alerts/rules/errors', {
              environment: env,
              rule: {
                name: 'Checkout errors',
                conditions: [{ kind: 'issue.new' }, { kind: 'errors', threshold: 1 }],
                windowMinutes: 1440,
                channels: ['ops', 'mail'],
                enabled: true,
              },
              reason: 'x',
            })
            .should.equal('200')
          const check = '/observe/alerts/check?to=2026-12-02T12:00:00Z'
          await admin
            .cron(check, 'wrong')
            .should.equal(
              '401 {"type":"about:blank","title":"The cron secret is wrong or not set","status":401,"code":"UNAUTHENTICATED"}',
            )
          await admin
            .cron(check, 'contract-cron')
            .should.equal(
              `200 {"fired":[{"environment":"production","rule":"errors","signals":["errors","issue.new:${ISSUE}"],"failed":[]}]}`,
            )
          await receiver
            .posts()
            .should.eql([
              '/hook New issue: TypeError: No user 2 | 2 errors in 1440 min (more than 1)',
            ])
          await receiver.emails().should.eql(['ops@shop.example Benchdog alert: Checkout errors'])
          await admin.cron(check, 'contract-cron').should.equal('200 {"fired":[]}')
          await receiver
            .posts()
            .should.eql([
              '/hook New issue: TypeError: No user 2 | 2 errors in 1440 min (more than 1)',
            ])
          await as(host, 'val')
            .alertRules(env)
            .should.eql([`errors issue.new,errors ops,mail [errors,issue.new:${ISSUE}]`])
          await as(host, 'val')
            .configAudit(env)
            .should.eql([
              '1 observe.alert.channel alice x',
              '2 observe.alert.channel alice x',
              '3 observe.alert.rule alice x',
              `4 observe.alert.fired benchdog:alerts The alert "Checkout errors" fired: errors, issue.new:${ISSUE}`,
            ])
        } finally {
          await receiver.close()
        }
      }),
    )

    it(
      'sums the AI spans for each provider and model',
      withHost(true, async host => {
        await as(host, 'val')
          .ai(`environment=production&${RANGE}`)
          .should.eql(['openai gpt-4o-2024-08-06 1 0 120 30 0.00060 400'])
        await as(host, 'val').ai(`environment=production`).should.eql(['422 INVALID'])
      }),
    )

    it(
      'gives the log records, newest first, and finds them by text and by trace',
      withHost(true, async host => {
        const api = as(host, 'val')
        await api
          .logs(`/observe/logs?environment=production&${RANGE}`)
          .should.eql(['INFO Cart saved', 'ERROR Payment failed'])
        await api
          .logs(`/observe/logs?environment=production&${RANGE}&q=payment`)
          .should.eql(['ERROR Payment failed'])
        await api
          .logs(`/observe/logs?environment=production&${RANGE}&traceId=${TRACE}`)
          .should.eql(['ERROR Payment failed'])
        await api
          .logs(`/observe/logs?environment=production&${RANGE}&limit=1`)
          .should.eql(['INFO Cart saved'])
      }),
    )

    it(
      'keeps the environments apart',
      withHost(true, async host => {
        await as(host, 'val')
          .body(`/observe/events?environment=development&${RANGE}&interval=day`)
          .should.eql({ counts: [] })
      }),
    )

    it(
      'counts the rejected events by name and reason',
      withHost(true, async host => {
        await as(host, 'val')
          .body(`/observe/events/rejects?environment=production&${RANGE}`)
          .should.eql({ rejects: [{ name: 'cart.viewed', reason: 'TYPE /items', count: 1 }] })
      }),
    )

    it(
      'groups the error records into issues, with their releases',
      withHost(true, async host => {
        await as(host, 'val')
          .issues(`environment=production&${ISSUE_RANGE}`)
          .should.eql(['c open TypeError No user 2 2 1.1'])
        await as(host, 'val').issues(`environment=development&${ISSUE_RANGE}`).should.eql([])
        await as(host, 'val')
          .issues(`environment=production&${ISSUE_RANGE}&state=bad`)
          .should.eql(['422 INVALID'])
        // The console API data PRD, FR-5: the users of each issue, and the hours with hours=24.
        await as(host, 'val')
          .issueUsers(`environment=production&${ISSUE_RANGE}`)
          .should.eql(['c 2 none'])
        await as(host, 'val')
          .issueUsers(`environment=production&${ISSUE_RANGE}&hours=24`)
          .should.eql(['c 2 2026-12-02T00:00:00.000Z 000000000011000000000000'])
        // A backend error record has no identity: the count of users is not known.
        await as(host, 'val')
          .issueUsers('environment=development&from=2026-12-05T00:00:00Z&to=2026-12-06T00:00:00Z')
          .should.eql(['f - none'])
        await as(host, 'val')
          .issueUsers(`environment=production&${ISSUE_RANGE}&hours=7`)
          .should.eql(['422 INVALID'])
      }),
    )

    it(
      'gives the events of an issue with the stack, the breadcrumbs and the trace',
      withHost(true, async host => {
        await as(host, 'val')
          .issue(`environment=production&${ISSUE_RANGE}&limit=1`)
          .should.eql({
            state: 'open',
            release: null,
            browsers: ['Safari 18 1'],
            events: [
              {
                at: '2026-12-02T11:00:00',
                release: '1.1',
                path: '/cart',
                message: 'No user 2',
                stack: [
                  'TypeError: No user 2',
                  '    at a (https://shop.example/assets/app-3f9a2c1d.js:1:101)',
                ],
                breadcrumbs: ['click [data-test-pay]'],
                traceId: '2af7651916cd43dd8448eb211c80319c',
                replayId: 'replay-1',
                userId: 'user:bo',
                browser: 'Safari 18',
              },
            ],
          })
        // The console API data PRD, FR-6: a record from before OBSERVE.md 0.7 has no browser, and
        // the shares count only the records with a browser.
        await as(host, 'val')
          .issueEventBrowsers(`environment=production&${ISSUE_RANGE}`)
          .should.eql(['Safari 18 1', 'No user 2 Safari 18', 'No user -'])
        await as(host, 'val')
          .issue(`environment=development&${ISSUE_RANGE}`)
          .should.equal('404 NOT_FOUND')
      }),
    )

    it(
      'applies the source maps of the release to the stack, after an upload with audit',
      withHost(true, async host => {
        const upload = {
          environment: 'production',
          file: 'assets/app-3f9a2c1d.js',
          map: CART_MAP,
          reason: 'Release 1.1',
        }
        await as(host, 'val')
          .put('/observe/releases/1.1/sourcemaps', upload)
          .should.match(/^403 FORBIDDEN: /)
        await as(host, 'alice')
          .put('/observe/releases/1.1/sourcemaps', { ...upload, map: '{}' })
          .should.equal('422 INVALID: The map must be a version 3 source map with "mappings"')
        await as(host, 'alice')
          .put('/observe/releases/1.1/sourcemaps', {
            ...upload,
            file: 'https://shop.example/assets/app-3f9a2c1d.js',
          })
          .should.equal(
            '422 INVALID: "file" is the path of the minified file, with no scheme, host, leading / or query',
          )
        await as(host, 'alice').put('/observe/releases/1.1/sourcemaps', upload).should.equal('204')
        await as(host, 'val').releases('production').should.eql(['1.1 assets/app-3f9a2c1d.js'])
        await as(host, 'val')
          .newestStack(`environment=production&${ISSUE_RANGE}`)
          .should.eql(['TypeError: No user 2', '    at renderCart (src/cart.ts:10:3)'])
        await as(host, 'val')
          .configAudit('production')
          .should.eql(['1 observe.sourcemap alice Release 1.1'])
      }),
    )

    it(
      'sets the code metadata of a release with audit, and refuses unsafe values (FR-11)',
      withHost(true, async host => {
        const sha = '3f9a2c1d8e7b6a5c4d3e2f1a0b9c8d7e6f5a4b3c'
        const body = {
          environment: 'production',
          service: 'shop-api',
          repositoryUrl: 'https://github.com/alder/shop',
          commit: sha,
          pathMaps: [{ from: '/app/', to: 'api/' }],
          reason: 'Link api frames',
        }
        const put = (user: User, change: Record<string, unknown>) =>
          as(host, user).put('/observe/releases/1.2', { ...body, ...change })
        await put('val', {}).should.match(/^403 FORBIDDEN: /)
        await put('alice', { service: '' }).should.equal('422 INVALID: "service" is required')
        await put('alice', { repositoryUrl: 'javascript:alert(1)' }).should.equal(
          '422 INVALID: "repositoryUrl" must be an https URL',
        )
        await put('alice', { repositoryUrl: 'file:///srv/shop.git' }).should.equal(
          '422 INVALID: "repositoryUrl" must be an https URL',
        )
        await put('alice', { commit: 'main' }).should.equal(
          '422 INVALID: "commit" must be 7 to 40 hex digits',
        )
        await put('alice', {
          pathMaps: Array.from({ length: 21 }, () => ({ from: '/a/', to: 'b/' })),
        }).should.equal(
          '422 INVALID: "pathMaps" has at most 20 maps, each with "from" and "to" of 200 characters or less',
        )
        await put('alice', { pathMaps: [{ from: 'x'.repeat(201), to: 'b/' }] }).should.equal(
          '422 INVALID: "pathMaps" has at most 20 maps, each with "from" and "to" of 200 characters or less',
        )
        await as(host, 'val').releaseCode('production', '1.2').should.eql([])
        await put('alice', {}).should.equal('200')
        await as(host, 'val')
          .releaseCode('production', '1.2')
          .should.eql([`shop-api https://github.com/alder/shop ${sha} /app/=api/`])
        await put('alice', {
          service: 'shop-web',
          repositoryUrl: undefined,
          commit: 'ABCDEF0',
          pathMaps: [],
        }).should.equal('200')
        await put('alice', { pathMaps: [] }).should.equal('200')
        await as(host, 'val')
          .releaseCode('production', '1.2')
          .should.eql([`shop-api https://github.com/alder/shop ${sha} -`, 'shop-web - abcdef0 -'])
        await as(host, 'val').releaseCode('production', '1.3').should.eql([])
        await as(host, 'val').releaseCode('development', '1.2').should.eql([])
        await as(host, 'val')
          .releaseCodes('production')
          .should.eql([`1.2 shop-api ${sha}`, '1.2 shop-web abcdef0'])
        await as(host, 'val').releaseCodes('development').should.eql([])
        await as(host, 'val')
          .configAudit('production')
          .should.eql([
            '1 observe.release alice Link api frames',
            '2 observe.release alice Link api frames',
            '3 observe.release alice Link api frames',
          ])
      }),
    )

    it(
      'keeps the state of an issue with audit: resolved in a release, ignored, open again',
      withHost(true, async host => {
        const put = (body: Record<string, unknown>) =>
          as(host, 'alice').put(`/observe/issues/${ISSUE}`, {
            environment: 'production',
            reason: 'Triage',
            ...body,
          })
        await as(host, 'val')
          .put(`/observe/issues/${ISSUE}`, {
            environment: 'production',
            state: 'ignored',
            reason: 'x',
          })
          .should.match(/^403 FORBIDDEN: /)
        await put({ state: 'closed' }).should.equal(
          '422 INVALID: "state" must be open, resolved or ignored',
        )
        await put({ state: 'ignored', release: '1.2' }).should.equal(
          '422 INVALID: "release" is the release with the fix, only for a resolved issue',
        )
        await put({ state: 'resolved', release: '1.2' }).should.equal('200')
        const query = `environment=production&${ISSUE_RANGE}`
        await as(host, 'val')
          .issues(`${query}&state=resolved`)
          .should.eql(['c resolved TypeError No user 2 2 1.1'])
        await as(host, 'val').issues(`${query}&state=open`).should.eql([])
        await as(host, 'val').issueState(query).should.equal('resolved 1.2')
        await put({ state: 'ignored' }).should.equal('200')
        await as(host, 'val')
          .issues(`${query}&state=ignored`)
          .should.eql(['c ignored TypeError No user 2 2 1.1'])
        await put({ state: 'open' }).should.equal('200')
        await as(host, 'val')
          .issues(`${query}&state=open`)
          .should.eql(['c open TypeError No user 2 2 1.1'])
        await as(host, 'val')
          .configAudit('production')
          .should.eql([
            '1 observe.issue alice Triage',
            '2 observe.issue alice Triage',
            '3 observe.issue alice Triage',
          ])
      }),
    )

    it(
      'starts with an empty config',
      withHost(true, async host => {
        await as(host, 'val')
          .body('/observe/config?environment=production')
          .should.eql({
            rules: {},
            events: null,
            experiments: [],
            issues: [],
            alerts: { rules: [], channels: [], active: {} },
            releases: [],
          })
      }),
    )

    it(
      'stores the rules with an audit entry, and serves them in the client payload',
      withHost(true, async host => {
        const rules = {
          salt: '0123456789abcdef0123456789abcdef',
          redact: [{ id: 'orders', pattern: 'ORD-[0-9]{6}', action: 'hash' }],
          unmask: ['[data-test-price]'],
        }
        await as(host, 'alice')
          .put('/observe/rules', { environment: 'production', rules, reason: 'Hash the order ids' })
          .should.equal('200')
        await as(host, 'val')
          .body('/observe/config?environment=production')
          .should.eql({
            rules,
            events: null,
            experiments: [],
            issues: [],
            alerts: { rules: [], channels: [], active: {} },
            releases: [],
          })
        await as(host, 'val')
          .configAudit('production')
          .should.eql(['1 observe.rules alice Hash the order ids'])
        await as(host, 'val').clientRules('production').should.eql(rules)
        await as(host, 'val').clientRules('development').should.equal(null)
      }),
    )

    it(
      'makes a salt of 32 bytes for a hash rule with no salt, and refuses a short salt',
      withHost(true, async host => {
        const redact = [{ id: 'people', detect: ['email'], action: 'hash' }]
        await as(host, 'alice')
          .put('/observe/rules', { environment: 'production', rules: { redact }, reason: 'x' })
          .should.equal('200')
        await as(host, 'val').saltShape('production').should.equal('64 hex')
        await as(host, 'alice')
          .put('/observe/rules', {
            environment: 'production',
            rules: { salt: 'short', redact },
            reason: 'x',
          })
          .should.equal(
            '422 INVALID: The salt must have 32 bytes or more, because the Collector hash needs it. Leave it out, and the server makes one.',
          )
      }),
    )

    it(
      'refuses rules that are not valid, and custom patterns outside the portable subset',
      withHost(true, async host => {
        await as(host, 'alice')
          .put('/observe/rules', {
            environment: 'production',
            rules: { redact: [{ id: 'x', action: 'zap', keys: ['a'] }] },
            reason: 'x',
          })
          .should.match(/^422 INVALID: The rules are not valid/)
        await as(host, 'alice')
          .put('/observe/rules', {
            environment: 'production',
            rules: { redact: [{ id: 'p', pattern: '^a.b$', action: 'mask' }] },
            reason: 'x',
          })
          .should.equal(
            '422 INVALID: The pattern of rule "p": Do not use the anchors ^ and $. Do not use ".". Use a class such as [^\\n].',
          )
        await as(host, 'alice')
          .put('/observe/rules', { environment: 'production', rules: {} })
          .should.equal('422 INVALID: A reason (1 to 1000 characters) is required')
      }),
    )

    it(
      'stores capture rules with an audit entry, and serves them in the client payload',
      withHost(true, async host => {
        const rules = {
          unmask: ['[data-test-place-order]'],
          capture: {
            console: ['log', 'info', 'warn', 'error'],
            networkAllow: ['https://shop.example/orders'],
            headers: ['content-type', 'x-request-id'],
            bodies: true,
          },
        }
        await as(host, 'alice')
          .put('/observe/rules', {
            environment: 'production',
            rules,
            reason: 'Debug checkout payments',
          })
          .should.equal('200')
        await as(host, 'val')
          .configAudit('production')
          .should.eql(['1 observe.rules alice Debug checkout payments'])
        await as(host, 'val').clientRules('production').should.eql(rules)
      }),
    )

    it(
      'refuses a denied header, a URL pattern outside the subset and an unknown console level',
      withHost(true, async host => {
        const put = (capture: unknown) =>
          as(host, 'alice').put('/observe/rules', {
            environment: 'production',
            rules: { capture },
            reason: 'x',
          })
        await put({ headers: ['content-type', 'Authorization'] }).should.equal(
          '422 INVALID: Authorization is never recorded',
        )
        await put({ networkAllow: ['https://*.shop.example/orders'] }).should.equal(
          '422 INVALID: https://*.shop.example/orders is not a URL pattern. Use an http or https URL with no query, and * only as a whole path segment.',
        )
        await put({ console: ['trace'] }).should.match(/^422 INVALID: The rules are not valid/)
        await as(host, 'val')
          .put('/observe/rules', {
            environment: 'production',
            rules: { capture: { networkAllow: ['https://shop.example/orders'] } },
            reason: 'x',
          })
          .should.match(/^403 FORBIDDEN: /)
        await as(host, 'val').configAudit('production').should.eql([])
      }),
    )

    it(
      'stores the events file, and refuses one that is not valid',
      withHost(true, async host => {
        const events = { events: { 'page.opened': { properties: { path: { type: 'string' } } } } }
        await as(host, 'alice')
          .put('/observe/events-schema', { environment: 'production', events, reason: 'v1' })
          .should.equal('200')
        await as(host, 'val')
          .body('/observe/config?environment=production')
          .should.eql({
            rules: {},
            events,
            experiments: [],
            issues: [],
            alerts: { rules: [], channels: [], active: {} },
            releases: [],
          })
        await as(host, 'alice')
          .put('/observe/events-schema', {
            environment: 'production',
            events: { events: { e: { type: 'object', minimum: 1 } } },
            reason: 'v2',
          })
          .should.match(/^422 INVALID: The events file is not valid/)
        await as(host, 'val').configAudit('production').should.eql(['1 observe.events alice v1'])
      }),
    )

    it(
      'needs the admin role to change the config',
      withHost(true, async host => {
        await as(host, 'eve')
          .put('/observe/rules', { environment: 'development', rules: {}, reason: 'x' })
          .should.match(/^403 FORBIDDEN: /)
        await as(host, 'eve')
          .put('/observe/events-schema', {
            environment: 'development',
            events: { events: {} },
            reason: 'x',
          })
          .should.match(/^403 FORBIDDEN: /)
      }),
    )

    it(
      'records a consent choice with no sign-in, and checks it',
      withHost(true, async host => {
        const choice = { analytics: true, replay: false, marketing: false }
        await as(host, null)
          .post('/observe/consent', {
            environment: 'production',
            anonymousId: 'anon-1',
            choice,
            gpc: false,
            version: 'v1',
          })
          .should.equal('204')
        await as(host, null)
          .post('/observe/consent', {
            environment: 'production',
            choice: 'yes',
            gpc: false,
            version: 'v1',
          })
          .should.equal('422 INVALID')
        await as(host, 'alice')
          .subject('production', 'anon-1')
          .should.eql({
            ids: ['anon-1'],
            events: ['page.opened'],
            consent: [`v1 ${JSON.stringify(choice)}`],
            aliases: [],
          })
      }),
    )

    it(
      'links an anonymous id to the signed-in actor, and exports both',
      withHost(true, async host => {
        await as(host, null)
          .post('/observe/identify', { environment: 'production', anonymousId: 'anon-1' })
          .should.equal('401 UNAUTHENTICATED')
        await as(host, 'eve')
          .post('/observe/identify', { environment: 'production', anonymousId: 'anon-1' })
          .should.equal('204')
        await as(host, 'alice')
          .subject('production', 'user:eve')
          .should.eql({
            ids: ['anon-1', 'user:eve'],
            events: ['page.opened', 'signup.completed'],
            consent: [],
            aliases: ['anon-1 user:eve'],
          })
      }),
    )

    it(
      'deletes all that it keeps about a person, with an audit entry',
      withHost(true, async host => {
        await as(host, 'eve')
          .post('/observe/identify', { environment: 'production', anonymousId: 'anon-1' })
          .should.equal('204')
        // The console API data PRD, NFR-3: the count of users reads the records at query time.
        await as(host, 'val')
          .issueUsers(`environment=production&${ISSUE_RANGE}`)
          .should.eql(['c 2 none'])
        await as(host, 'alice')
          .delete('/observe/subjects/user%3Aeve?environment=production')
          .should.equal('422 INVALID')
        await as(host, 'alice')
          .delete('/observe/subjects/user%3Aeve?environment=production&reason=GDPR%20request%2042')
          .should.equal('204')
        await as(host, 'alice')
          .subject('production', 'user:eve')
          .should.eql({ ids: ['user:eve'], events: [], consent: [], aliases: [] })
        await as(host, 'alice')
          .subject('production', 'anon-1')
          .should.eql({
            ids: ['anon-1'],
            events: [],
            consent: [],
            aliases: [],
          })
        await as(host, 'val')
          .issueUsers(`environment=production&${ISSUE_RANGE}`)
          .should.eql(['c 1 none'])
        // The console API data PRD, WI-7: this changes an assertion that passed before. Each
        // export above writes an observe.subject.export entry (DEC-8), and the observe.subject.*
        // entries are for the admin role only (FR-8, NFR-3). val, a viewer, gets none of them.
        await as(host, 'alice')
          .configAudit('production')
          .should.eql([
            '1 observe.subject.delete alice GDPR request 42',
            '2 observe.subject.export alice',
            '3 observe.subject.export alice',
          ])
        await as(host, 'val').configAudit('production').should.eql([])
      }),
    )

    // The console API data PRD, FR-8 and DEC-8: an export writes an audit entry, and the reason
    // is optional.
    it(
      'writes an audit entry for each export, with the reason when the caller sends one',
      withHost(true, async host => {
        await as(host, 'val')
          .status('/observe/subjects/user%3Aeve?environment=production&reason=Ticket%201')
          .should.equal('403 FORBIDDEN')
        await as(host, 'alice')
          .status('/observe/subjects/user%3Aeve?environment=production&reason=')
          .should.equal('422 INVALID')
        await as(host, 'alice').configAudit('production').should.eql([])
        await as(host, 'alice')
          .status('/observe/subjects/user%3Aeve?environment=production&reason=Ticket%201')
          .should.equal('200')
        await as(host, 'alice')
          .status('/observe/subjects/anon-1?environment=production')
          .should.equal('200')
        await as(host, 'alice')
          .configAudit('production')
          .should.eql(['1 observe.subject.export alice Ticket 1', '2 observe.subject.export alice'])
        await as(host, 'alice')
          .configAuditAfter('production')
          .should.eql(['{"subject":"user:eve"}', '{"subject":"anon-1"}'])
        await as(host, 'val').configAudit('production').should.eql([])
      }),
    )

    it(
      'needs the admin role to export or delete a person',
      withHost(true, async host => {
        await as(host, 'val')
          .status('/observe/subjects/user%3Aeve?environment=production')
          .should.equal('403 FORBIDDEN')
        await as(host, 'val')
          .delete('/observe/subjects/user%3Aeve?environment=production&reason=x')
          .should.equal('403 FORBIDDEN')
      }),
    )

    const FLAG = {
      key: 'checkout',
      type: 'string',
      enabled: true,
      offVariation: 'control',
      onVariation: 'control',
      variations: [
        { key: 'control', value: 'control' },
        { key: 'blue', value: 'blue' },
      ],
      fallthrough: {
        rollout: [
          { variation: 'control', weight: 50 },
          { variation: 'blue', weight: 50 },
        ],
      },
    }
    const metric = (id: string, event: string, extra: Record<string, unknown>) => ({
      id,
      event,
      windowDays: 1,
      ...extra,
    })
    const EXPERIMENT = {
      key: 'checkout-test',
      flag: 'checkout',
      control: 'control',
      treatments: ['blue'],
      primary: metric('revenue', 'purchase', {
        aggregate: 'sum',
        property: 'total',
        direction: 'increase',
      }),
      guardrails: [metric('errors', 'error.shown', { aggregate: 'count', direction: 'decrease' })],
      minimumEffect: 1,
      status: 'running',
      startedAt: '2026-12-05T00:00:00.000Z',
    }
    const start = async (host: Host) => {
      await as(host, 'alice')
        .put('/environments/production/flags/checkout', { flag: FLAG, reason: 'test' })
        .should.equal('200')
      await as(host, 'alice')
        .put('/observe/experiments/checkout-test', {
          environment: 'production',
          experiment: EXPERIMENT,
          reason: 'Test the blue button',
        })
        .should.equal('200')
    }

    it(
      'stores an experiment, and checks that its flag has the variations',
      withHost(true, async host => {
        await start(host)
        await as(host, 'val')
          .body('/observe/experiments?environment=production')
          .should.eql({ experiments: [EXPERIMENT] })
        await as(host, 'alice')
          .put('/observe/experiments/checkout-test', {
            environment: 'production',
            experiment: { ...EXPERIMENT, treatments: ['green'] },
            reason: 'x',
          })
          .should.equal('422 INVALID: The flag "checkout" has no variation "green"')
        await as(host, 'val')
          .put('/observe/experiments/checkout-test', {
            environment: 'production',
            experiment: EXPERIMENT,
            reason: 'x',
          })
          .should.match(/^403 FORBIDDEN: /)
      }),
    )

    it(
      'gives the results: the arms, the sample ratio, the primary metric and the guardrails',
      withHost(true, async host => {
        await start(host)
        await as(host, 'val')
          .results(
            '/observe/experiments/checkout-test/results?environment=production&to=2026-12-06T00:00:00Z',
          )
          .should.eql([
            'arms {"blue":3,"control":3} mismatch false',
            'primary revenue blue 11 -> 21 significant',
            'guardrail errors blue 0 -> 1 significant harmful',
          ])
      }),
    )

    it(
      'stops an experiment when a guardrail is harmful, as benchdog:experiments',
      withHost(true, async host => {
        await start(host)
        await as(host, null).cron('/observe/experiments/check', 'wrong').should.match(/^401 /)
        await as(host, null)
          .cron('/observe/experiments/check?to=2026-12-06T00:00:00Z', 'contract-cron')
          .should.equal(
            '200 {"stopped":[{"environment":"production","experiment":"checkout-test","metric":"errors","approval":false}]}',
          )
        await as(host, 'val')
          .flagAndExperiment('production', 'checkout', 'checkout-test')
          .should.eql({
            fallthrough: { variation: 'control' },
            status: 'stopped',
            stoppedReason: 'The guardrail "errors" is harmful for "blue"',
          })
      }),
    )

    it(
      'needs a sign-in, and the viewer role in the environment',
      withHost(true, async host => {
        const path = `/observe/events?environment=production&${RANGE}&interval=day`
        await as(host, null).status(path).should.equal('401 UNAUTHENTICATED')
        await as(host, 'amy').status(path).should.equal('403 FORBIDDEN')
        await as(host, 'amy')
          .status(`/observe/traces/${TRACE}?environment=production`)
          .should.equal('403 FORBIDDEN')
        await as(host, 'amy')
          .status(`/observe/logs?environment=production&${RANGE}`)
          .should.equal('403 FORBIDDEN')
      }),
    )

    it(
      'refuses a query that is not valid',
      withHost(true, async host => {
        const api = as(host, 'val')
        await api
          .status(`/observe/events?environment=staging&${RANGE}`)
          .should.equal('404 NOT_FOUND')
        await api.status(`/observe/events?${RANGE}&interval=day`).should.equal('422 INVALID')
        await api
          .status('/observe/events?environment=production&from=2026-12-03T00:00:00Z&interval=day')
          .should.equal('422 INVALID')
        await api
          .status(
            '/observe/events?environment=production&from=yesterday&to=2026-12-03T00:00:00Z&interval=day',
          )
          .should.equal('422 INVALID')
        await api
          .status(
            '/observe/events?environment=production&from=2026-12-04T00:00:00Z&to=2026-12-03T00:00:00Z&interval=day',
          )
          .should.equal('422 INVALID')
        await api
          .status(`/observe/events?environment=production&${RANGE}&interval=minute`)
          .should.equal('422 INVALID')
        await api
          .status(`/observe/logs?environment=production&${RANGE}&limit=501`)
          .should.equal('422 INVALID')
        await api
          .status('/observe/traces/not-a-trace?environment=production')
          .should.equal('422 INVALID')
      }),
    )
  })
}
