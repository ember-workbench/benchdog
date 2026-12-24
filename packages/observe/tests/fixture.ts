import type { OtlpLogsRequest, OtlpTracesRequest } from '../src/index.js'

/**
 * The OTLP data of the store contract. Each run uses its own service and environment names
 * (`<run>-production`), so a shared ClickHouse database can hold the data of more than one run.
 */
export function contractData(run: string, base: number) {
  const service = `${run}-shop`
  const ns = (ms: number) => `${BigInt(base + ms) * 1_000_000n}`
  const resource = (environment: string, release?: string) => ({
    attributes: [
      { key: 'service.name', value: { stringValue: service } },
      { key: 'deployment.environment.name', value: { stringValue: `${run}-${environment}` } },
      ...(release ? [{ key: 'service.version', value: { stringValue: release } }] : []),
    ],
  })
  const event = (ms: number, name: string, actor: string) => ({
    timeUnixNano: ns(ms),
    eventName: name,
    attributes: [
      { key: 'user.id', value: { stringValue: actor } },
      { key: 'total', value: { doubleValue: 9.5 } },
    ],
  })

  const exposure = (
    ms: number,
    unit: string,
    variant: string,
    key = 'user.id',
    flag = 'checkout',
  ) => ({
    timeUnixNano: ns(ms),
    eventName: 'feature_flag.evaluation',
    attributes: [
      { key, value: { stringValue: unit } },
      { key: 'feature_flag.key', value: { stringValue: flag } },
      { key: 'feature_flag.result.variant', value: { stringValue: variant } },
    ],
  })
  const purchase = (ms: number, unit: string, total: number, key = 'user.id') => ({
    timeUnixNano: ns(ms),
    eventName: 'purchase',
    attributes: [
      { key, value: { stringValue: unit } },
      { key: 'total', value: { doubleValue: total } },
    ],
  })

  // The Collector sets `benchdog.reject` on an event that fails the events file.
  const reject = (ms: number, name: string, reason: string) => ({
    timeUnixNano: ns(ms),
    eventName: name,
    attributes: [{ key: 'benchdog.reject', value: { stringValue: reason } }],
  })

  // An error record of the RUM or a backend SDK: the fingerprint puts it in an issue.
  // `ids`: the identity of a RUM error record (`user.id` or `benchdog.anonymous_id`).
  const error = (
    ms: number,
    print: string,
    type: string,
    message: string,
    ids: Record<string, string> = {},
  ) => ({
    timeUnixNano: ns(ms),
    severityText: 'ERROR',
    severityNumber: 17,
    traceId: '1af7651916cd43dd8448eb211c80319c',
    spanId: 'a7ad6b7169203331',
    attributes: [
      { key: 'exception.type', value: { stringValue: type } },
      { key: 'exception.message', value: { stringValue: message } },
      { key: 'benchdog.fingerprint', value: { stringValue: print } },
      ...Object.entries(ids).map(([key, value]) => ({ key, value: { stringValue: value } })),
    ],
  })
  const SAFARI = { 'user_agent.name': 'Safari', 'user_agent.version': '18' }
  const A = 'a'.repeat(64)
  const B = 'b'.repeat(64)
  const errorsOf = (release: string | undefined, logRecords: ReturnType<typeof error>[]) => ({
    resource: resource('errors', release),
    scopeLogs: [{ logRecords }],
  })

  const vital = (ms: number, name: string, value: number) => ({
    timeUnixNano: ns(ms),
    attributes: [
      { key: 'benchdog.kind', value: { stringValue: 'web_vital' } },
      { key: 'web_vital.name', value: { stringValue: name } },
      { key: 'web_vital.value', value: { doubleValue: value } },
    ],
  })

  // A chunk of a session replay: rrweb events as JSON in the body.
  const chunk = (ms: number, replay: string, seq: number, ids: Record<string, string>) => ({
    timeUnixNano: ns(ms),
    eventName: 'benchdog.replay',
    body: { stringValue: JSON.stringify([{ type: 3, timestamp: base + ms, data: { seq } }]) },
    attributes: [
      { key: 'benchdog.replay.id', value: { stringValue: replay } },
      { key: 'benchdog.replay.seq', value: { intValue: String(seq) } },
      ...Object.entries(ids).map(([key, value]) => ({ key, value: { stringValue: value } })),
    ],
  })
  const person = { 'session.id': 's1', 'user.id': 'user:7' }
  const MAC_CHROME =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  // The summary attributes of a chunk of a new SDK (OBSERVE.md section 8.2).
  const summary = (page: number, counts: Record<string, number>, first?: string) => ({
    ...person,
    'benchdog.replay.page': String(page),
    ...(first ? { 'benchdog.replay.url': first, 'user_agent.original': MAC_CHROME } : {}),
    ...Object.fromEntries(
      Object.entries(counts).map(([key, value]) => [`benchdog.replay.${key}`, String(value)]),
    ),
  })

  // The code links (schema 007): spans and log records of `code` with a code origin. `PAY` is
  // the file of the Code page tests. A frame list with no `code.*` gives the code of an error.
  const codeResource = (name: string, release: string) => ({
    attributes: [
      { key: 'service.name', value: { stringValue: `${run}-${name}` } },
      { key: 'deployment.environment.name', value: { stringValue: `${run}-code` } },
      { key: 'service.version', value: { stringValue: release } },
    ],
  })
  const values = (attributes: Record<string, string | number | boolean>) =>
    Object.entries(attributes).map(([key, value]) => ({
      key,
      value:
        typeof value === 'number'
          ? { intValue: String(value) }
          : typeof value === 'boolean'
            ? { boolValue: value }
            : { stringValue: value },
    }))
  const PAY = 'app/services/payment_service.rb'
  const CODE_TRACE = '5af7651916cd43dd8448eb211c80319c'
  const WEB_TRACE = '6af7651916cd43dd8448eb211c80319c'
  const origin = (file: string, line: number, fn: string) => ({
    'code.file.path': file,
    'code.line.number': line,
    'code.function.name': fn,
  })
  // The old attribute names (NFR-6 of the code links PRD).
  const OLD_REFUND = {
    'code.filepath': PAY,
    'code.lineno': 41,
    'code.function': 'PaymentService#refund',
  }
  const codeSpan = (
    spanId: string,
    name: string,
    ms: number,
    duration: number,
    attributes: Record<string, string | number | boolean>,
    traceId = CODE_TRACE,
  ) => ({
    traceId,
    spanId,
    ...(spanId.startsWith('b') && spanId !== 'b000000000000001'
      ? { parentSpanId: 'b000000000000001' }
      : {}),
    name,
    kind: 1,
    startTimeUnixNano: ns(ms),
    endTimeUnixNano: ns(ms + duration),
    attributes: values(attributes),
  })
  const frames = (lines: string[]) =>
    JSON.stringify([
      {
        function: 'call',
        file: '/usr/lib/ruby/gems/3.3.0/gems/stripe-12/lib/x.rb',
        line: 9,
        inApp: false,
      },
      {
        function: 'PaymentService#charge',
        file: PAY,
        line: 27,
        inApp: true,
        context: { start: 24, hit: 27, lines },
      },
    ])
  const codeLog = (
    ms: number,
    severityText: string,
    body: string,
    attributes: Record<string, string | number | boolean>,
    trace: { traceId?: string; spanId?: string } = {},
  ) => ({
    timeUnixNano: ns(ms),
    severityText,
    severityNumber: severityText === 'ERROR' ? 17 : 9,
    body: { stringValue: body },
    ...trace,
    attributes: values(attributes),
  })
  const charge = { traceId: CODE_TRACE, spanId: 'b000000000000002' }
  const declined = (ms: number, lines: string[], extra: Record<string, string> = {}) =>
    codeLog(
      ms,
      'ERROR',
      'PaymentDeclined: card_declined',
      {
        'exception.type': 'PaymentDeclined',
        'exception.message': 'card_declined',
        'benchdog.fingerprint': 'e'.repeat(64),
        'benchdog.frames': frames(lines),
        ...extra,
      },
      charge,
    )
  const codeLogs = [
    {
      resource: codeResource('shop', '1.2'),
      scopeLogs: [
        {
          logRecords: [
            codeLog(15, 'WARN', 'Card declined', origin(PAY, 26, 'PaymentService#charge'), charge),
            codeLog(16, 'INFO', 'Charging', origin(PAY, 26, 'PaymentService#charge')),
            codeLog(17, 'DEBUG', 'Refund check', { ...OLD_REFUND, 'code.lineno': 19 }),
            declined(300, ['old']),
            declined(350, ['new'], { 'benchdog.replay.id': 'replay-9' }),
            // An event is not a log record: it has no code line.
            {
              ...codeLog(20, '', '', origin(PAY, 26, 'PaymentService#charge')),
              eventName: 'checkout.completed',
            },
          ],
        },
      ],
    },
    {
      resource: codeResource('web', '2026.12.4'),
      scopeLogs: [
        {
          logRecords: [
            codeLog(
              1500,
              'ERROR',
              'CardError: declined',
              {
                ...origin('web/src/checkout.ts', 88, 'placeOrder'),
                'exception.type': 'CardError',
                'benchdog.fingerprint': '9'.repeat(64),
              },
              { traceId: WEB_TRACE, spanId: 'c000000000000001' },
            ),
          ],
        },
      ],
    },
  ]
  const codeTraces = [
    {
      // The error keeps the trace in sampling.
      resource: codeResource('shop', '1.2'),
      scopeSpans: [
        {
          spans: [
            {
              ...codeSpan(
                'b000000000000001',
                'POST /orders',
                0,
                400,
                origin('app/controllers/orders_controller.rb', 12, 'OrdersController#create'),
              ),
              status: { code: 2 },
            },
            codeSpan(
              'b000000000000002',
              'charge',
              10,
              100,
              origin(PAY, 18, 'PaymentService#charge'),
            ),
            codeSpan(
              'b000000000000003',
              'charge',
              120,
              300,
              origin(PAY, 18, 'PaymentService#charge'),
            ),
            codeSpan('b000000000000004', 'refund', 150, 50, OLD_REFUND),
            // A path of a deploy: the file of the repository is its end.
            codeSpan(
              'b000000000000005',
              'sync',
              200,
              20,
              origin('/app/app/services/payment_service.rb', 48, 'PaymentService#sync'),
            ),
            // Not the same file: `PAY` is not after a `/`.
            codeSpan(
              'b000000000000006',
              'other',
              230,
              10,
              origin('myapp/services/payment_service.rb', 5, 'Other#sync'),
            ),
            codeSpan('b000000000000007', 'SELECT orders', 240, 5, {}),
          ],
        },
      ],
    },
    {
      // The replay keeps the trace in sampling.
      resource: codeResource('web', '2026.12.4'),
      scopeSpans: [
        {
          spans: [
            codeSpan(
              'c000000000000001',
              'click #pay',
              1000,
              900,
              { ...origin('web/src/checkout.ts', 88, 'placeOrder'), 'benchdog.replay': true },
              WEB_TRACE,
            ),
          ],
        },
      ],
    },
  ]

  const logs: OtlpLogsRequest = {
    resourceLogs: [
      {
        resource: resource('production'),
        scopeLogs: [
          {
            logRecords: [
              event(0, 'checkout.completed', 'user:1'),
              event(60_000, 'checkout.completed', 'user:2'),
              event(120_000, 'cart.viewed', 'user:1'),
              event(3_600_000 + 5_000, 'checkout.completed', 'user:3'),
              reject(10_000, 'checkout.completed', 'REQUIRED /order_id'),
              reject(20_000, 'checkout.completed', 'REQUIRED /order_id'),
              reject(30_000, 'checkout.started', 'UNKNOWN_EVENT '),
              {
                timeUnixNano: ns(1_000),
                severityText: 'INFO',
                severityNumber: 9,
                body: { stringValue: 'Payment accepted for order 42' },
                traceId: '0af7651916cd43dd8448eb211c80319c',
                spanId: 'b7ad6b7169203331',
                attributes: [{ key: 'order.id', value: { intValue: '42' } }],
              },
              {
                timeUnixNano: ns(2_000),
                severityText: 'WARN',
                severityNumber: 13,
                body: { stringValue: 'Slow payment provider' },
              },
            ],
          },
        ],
      },
      {
        // The experiment `checkout`: exposures and purchases. `ms` is from 10:00.
        resource: resource('experiment'),
        scopeLogs: [
          {
            logRecords: [
              exposure(0, 'user:a', 'control'),
              exposure(600_000, 'user:a', 'treatment'),
              exposure(60_000, 'user:b', 'treatment'),
              exposure(120_000, 'anon-c', 'treatment', 'benchdog.anonymous_id'),
              exposure(180_000, 'user:d', 'control'),
              { ...exposure(0, 'user:e', 'on'), attributes: [] },
              // An exposure of another flag, in the next hour (the exposure counts).
              exposure(3_600_000, 'user:f', 'on', 'user.id', 'search'),
              // An event with no identity (cookieless mode): its name has no user count.
              { timeUnixNano: ns(240_000), eventName: 'page.viewed', attributes: [] },
              purchase(300_000, 'user:a', 10),
              purchase(-3_600_000, 'user:a', 5),
              purchase(360_000, 'user:b', 20),
              purchase(420_000, 'user:b', 30),
              purchase(480_000, 'anon-c', 7, 'benchdog.anonymous_id'),
              purchase(2 * 86_400_000, 'user:d', 99),
            ],
          },
        ],
      },
      {
        resource: resource('development'),
        scopeLogs: [
          {
            logRecords: [
              event(0, 'checkout.completed', 'user:9'),
              {
                timeUnixNano: ns(1_500),
                severityText: 'INFO',
                severityNumber: 9,
                body: { stringValue: 'Payment accepted in development' },
              },
            ],
          },
        ],
      },
      // The records of issue A have 2 identities: user:1 two times, and anon-2. B has none.
      // A has 2 records in Safari 18 and 1 in Chrome 131. B has no browser (OBSERVE.md 0.7).
      errorsOf('1.0', [
        error(0, A, 'TypeError', 'No user 1', { 'user.id': 'user:1', ...SAFARI }),
        error(60_000, A, 'TypeError', 'No user 1', { 'user.id': 'user:1', ...SAFARI }),
      ]),
      errorsOf('1.1', [
        error(120_000, A, 'TypeError', 'No user 2', {
          'benchdog.anonymous_id': 'anon-2',
          'user_agent.name': 'Chrome',
          'user_agent.version': '131',
        }),
        error(30_000, B, 'RangeError', 'Bad page'),
        // Out of the range of the contract.
        error(2 * 86_400_000, B, 'RangeError', 'Bad page'),
      ]),
      {
        resource: resource('errors'),
        scopeLogs: [
          {
            logRecords: [
              error(90_000, B, 'RangeError', 'Bad page'),
              {
                timeUnixNano: ns(100_000),
                severityText: 'ERROR',
                severityNumber: 17,
                body: { stringValue: 'An error log with no fingerprint is not an issue' },
              },
            ],
          },
        ],
      },
      {
        // Web vitals of the RUM, for the alert metrics.
        resource: resource('vitals'),
        scopeLogs: [
          {
            logRecords: [
              ...[1200, 2500, 1800, 3000].map((v, i) => vital(i * 1000, 'LCP', v)),
              vital(5000, 'CLS', 0.1),
            ],
          },
        ],
      },
      {
        resource: resource('replay', '2026.12.4'),
        scopeLogs: [
          {
            logRecords: [
              chunk(5_000, 'r1', 1, summary(1, { active_ms: 1000 })),
              chunk(
                0,
                'r1',
                0,
                summary(1, { active_ms: 3000 }, 'https://shop.example/products/oak-desk'),
              ),
              chunk(10_000, 'r1', 2, summary(1, { rage_clicks: 1, active_ms: 2000 })),
              chunk(60_000, 'r2', 0, { 'benchdog.anonymous_id': 'anon-9' }),
              // Page load 2 of session s1. Chunk 1 is missing.
              chunk(
                20_000,
                'r4',
                0,
                summary(
                  2,
                  { errors: 1, failed_requests: 1, console_errors: 2, active_ms: 4000 },
                  'https://shop.example/checkout',
                ),
              ),
              chunk(30_000, 'r4', 2, summary(2, { dead_clicks: 1, active_ms: 500 })),
              // The errors of r4: one in its time, and one 2 minutes after its end.
              {
                ...error(25_000, 'c'.repeat(64), 'CardError', 'Your card was declined.'),
                attributes: [
                  ...error(25_000, 'c'.repeat(64), 'CardError', 'x').attributes.filter(
                    a => a.key !== 'exception.message',
                  ),
                  { key: 'exception.message', value: { stringValue: 'Your card was declined.' } },
                  { key: 'benchdog.replay.id', value: { stringValue: 'r4' } },
                ],
              },
              {
                ...error(150_000, 'd'.repeat(64), 'TypeError', 'Later'),
                attributes: [
                  ...error(150_000, 'd'.repeat(64), 'TypeError', 'Later').attributes,
                  { key: 'benchdog.replay.id', value: { stringValue: 'r4' } },
                ],
              },
              // Out of the range of the contract.
              chunk(2 * 86_400_000, 'r3', 0, {}),
            ],
          },
        ],
      },
      ...codeLogs,
    ],
  }

  const AI_TRACE = '3af7651916cd43dd8448eb211c80319c'
  const genAi = (
    spanId: string,
    name: string,
    ms: number,
    duration: number,
    attributes: Record<string, string | number>,
    error = false,
  ) => ({
    traceId: AI_TRACE,
    spanId,
    parentSpanId: 'a000000000000001',
    name,
    kind: 3,
    startTimeUnixNano: ns(ms),
    endTimeUnixNano: ns(ms + duration),
    attributes: Object.entries(attributes).map(([key, value]) => ({
      key,
      value:
        typeof value === 'string'
          ? { stringValue: value }
          : Number.isInteger(value)
            ? { intValue: String(value) }
            : { doubleValue: value },
    })),
    ...(error ? { status: { code: 2 } } : {}),
  })
  const chat = {
    'gen_ai.operation.name': 'chat',
    'gen_ai.provider.name': 'openai',
    'gen_ai.request.model': 'gpt-4o',
    'gen_ai.response.model': 'gpt-4o-2024-08-06',
  }
  const aiSpans = [
    {
      traceId: AI_TRACE,
      spanId: 'a000000000000001',
      name: 'POST /chat',
      kind: 2,
      startTimeUnixNano: ns(0),
      endTimeUnixNano: ns(900),
      status: { code: 2 },
    },
    genAi('a000000000000002', 'embeddings text-embedding-3-small', 50, 50, {
      'gen_ai.operation.name': 'embeddings',
      'gen_ai.system': 'openai',
      'gen_ai.request.model': 'text-embedding-3-small',
      'gen_ai.usage.input_tokens': 8,
      'benchdog.gen_ai.cost_usd': 0.00001,
    }),
    genAi('a000000000000003', 'chat gpt-4o', 100, 600, {
      ...chat,
      'gen_ai.usage.input_tokens': 120,
      'gen_ai.usage.output_tokens': 30,
      'benchdog.gen_ai.cost_usd': 0.0006,
    }),
    genAi(
      'a000000000000004',
      'chat gpt-4o',
      750,
      100,
      { ...chat, 'gen_ai.usage.input_tokens': 50, 'benchdog.gen_ai.cost_usd': 0.0002 },
      true,
    ),
  ]

  // The traces list (FR-10 of the code links PRD): two traces of `api` and `db` in `traces`.
  // The error and the replay keep the traces in sampling.
  const listResource = (name: string, release: string) => ({
    attributes: [
      { key: 'service.name', value: { stringValue: `${run}-${name}` } },
      { key: 'deployment.environment.name', value: { stringValue: `${run}-traces` } },
      { key: 'service.version', value: { stringValue: release } },
    ],
  })
  const listSpan = (
    traceId: string,
    spanId: string,
    name: string,
    ms: number,
    duration: number,
    parentSpanId?: string,
  ) => ({
    traceId,
    spanId,
    ...(parentSpanId ? { parentSpanId } : {}),
    name,
    kind: 2,
    startTimeUnixNano: ns(ms),
    endTimeUnixNano: ns(ms + duration),
  })
  const CART_TRACE = '7af7651916cd43dd8448eb211c80319c'
  const HOME_TRACE = '8af7651916cd43dd8448eb211c80319c'
  const listTraces = [
    {
      resource: listResource('api', '2.0'),
      scopeSpans: [
        {
          spans: [
            {
              ...listSpan(CART_TRACE, 'f000000000000001', 'GET /cart', 0, 300),
              status: { code: 2 },
            },
            listSpan(CART_TRACE, 'f000000000000003', 'render', 160, 100, 'f000000000000001'),
          ],
        },
      ],
    },
    {
      resource: listResource('api', '2.1'),
      scopeSpans: [
        {
          spans: [
            {
              ...listSpan(HOME_TRACE, 'f000000000000011', 'GET /home', 2000, 1200),
              attributes: [{ key: 'benchdog.replay', value: { boolValue: true } }],
            },
          ],
        },
      ],
    },
    {
      resource: listResource('db', '9.1'),
      scopeSpans: [
        {
          spans: [
            listSpan(CART_TRACE, 'f000000000000002', 'SELECT carts', 50, 100, 'f000000000000001'),
            listSpan(HOME_TRACE, 'f000000000000012', 'SELECT home', 2100, 300, 'f000000000000011'),
          ],
        },
      ],
    },
  ]

  const traces: OtlpTracesRequest = {
    resourceSpans: [
      ...listTraces,
      {
        // A request of the replay r4: its trace is kept (OBSERVE.md section 8.2).
        resource: resource('replay', '2026.12.4'),
        scopeSpans: [
          {
            spans: [
              {
                traceId: 'eaf7651916cd43dd8448eb211c80319c',
                spanId: 'e000000000000001',
                name: 'POST /orders',
                kind: 3,
                startTimeUnixNano: ns(25_100),
                endTimeUnixNano: ns(26_390),
                attributes: [
                  { key: 'benchdog.replay', value: { boolValue: true } },
                  { key: 'benchdog.replay.id', value: { stringValue: 'r4' } },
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
                traceId: '0af7651916cd43dd8448eb211c80319c',
                spanId: 'c8be7c827a314442',
                parentSpanId: 'b7ad6b7169203331',
                name: 'SELECT orders',
                kind: 3,
                startTimeUnixNano: ns(1_100),
                endTimeUnixNano: ns(1_120),
                attributes: [{ key: 'db.system', value: { stringValue: 'postgresql' } }],
              },
              {
                traceId: '0af7651916cd43dd8448eb211c80319c',
                spanId: 'b7ad6b7169203331',
                name: 'POST /checkout',
                kind: 2,
                startTimeUnixNano: ns(1_000),
                endTimeUnixNano: ns(1_250),
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'http.response.status_code', value: { intValue: '500' } },
                ],
                status: { code: 2, message: 'boom' },
              },
            ],
          },
        ],
      },
      {
        // A chat request with AI spans (OTel GenAI conventions). The error keeps it in sampling.
        resource: resource('ai'),
        scopeSpans: [{ spans: aiSpans }],
      },
      ...codeTraces,
    ],
  }

  return { logs, traces }
}
