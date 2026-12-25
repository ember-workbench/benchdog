// The traces of the demo shop: the checkout story, and the random traces of each service.
import { DAY, MIN } from './demo-shop.ts'
import type { Shop, SpanInput, TraceRef } from './demo-shop.ts'

/** The trace id of the checkout story. */
export const HERO_TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736'
/** The replay of the checkout story. */
export const HERO_REPLAY = 'replay-checkout'

export const ROUTES = [
  {
    route: 'products.index',
    path: '/products',
    api: 'GET /products',
    action: 'ProductsController#index',
  },
  {
    route: 'products.show',
    path: '/products/42',
    api: 'GET /products/:id',
    action: 'ProductsController#show',
  },
  { route: 'cart', path: '/cart', api: 'GET /cart', action: 'CartsController#show' },
  {
    route: 'checkout',
    path: '/checkout',
    api: 'POST /checkout/quote',
    action: 'CheckoutController#quote',
  },
  {
    route: 'account.orders',
    path: '/account/orders',
    api: 'GET /orders',
    action: 'OrdersController#index',
  },
] as const

const FLAG = { 'feature_flag.new-checkout': 'on' }

/** The spans of the story, in order. `start` is in ms after the click; `parent` is a key. */
const STORY_SPANS: (SpanInput & { key: string })[] = [
  {
    key: 'click',
    service: 'shop-web',
    name: 'click [data-test-place-order]',
    kind: 'internal',
    start: 0,
    ms: 1460,
    attributes: { ...FLAG, 'benchdog.replay': true, 'benchdog.replay.id': HERO_REPLAY },
  },
  {
    key: 'route',
    service: 'shop-web',
    name: 'route checkout.confirm',
    kind: 'internal',
    start: 6,
    ms: 1430,
    parent: 'click',
    attributes: { 'route.to': 'checkout.confirm', 'route.from': 'checkout', ...FLAG },
  },
  {
    key: 'fetch',
    service: 'shop-web',
    name: 'POST /orders',
    kind: 'client',
    start: 18,
    ms: 1290,
    parent: 'route',
    attributes: {
      'http.request.method': 'POST',
      'url.full': 'https://shop.example/api/orders',
      'http.response.status_code': 201,
    },
  },
  {
    key: 'request',
    service: 'shop-api',
    name: 'OrdersController#create',
    kind: 'server',
    start: 40,
    ms: 1240,
    parent: 'fetch',
    attributes: {
      'http.request.method': 'POST',
      'http.route': '/orders',
      'http.response.status_code': 201,
      'code.function': 'create',
      'code.namespace': 'OrdersController',
      ...FLAG,
    },
  },
  {
    key: 'select',
    service: 'shop-api',
    name: 'SELECT products',
    kind: 'client',
    start: 52,
    ms: 9,
    parent: 'request',
    attributes: {
      'db.system': 'postgresql',
      'db.statement': 'SELECT "products".* FROM "products" WHERE "products"."id" IN ($1, $2, $3)',
    },
  },
  {
    key: 'insert',
    service: 'shop-api',
    name: 'INSERT orders',
    kind: 'client',
    start: 66,
    ms: 14,
    parent: 'request',
    attributes: {
      'db.system': 'postgresql',
      'db.statement': 'INSERT INTO "orders" ("user_id", "total", "currency") VALUES ($1, $2, $3)',
    },
  },
  {
    key: 'ai',
    service: 'shop-api',
    name: 'chat claude-sonnet-4-5',
    kind: 'client',
    start: 96,
    ms: 1120,
    parent: 'request',
    attributes: {
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'anthropic',
      'gen_ai.request.model': 'claude-sonnet-4-5',
      'gen_ai.response.model': 'claude-sonnet-4-5',
      'gen_ai.usage.input_tokens': 812,
      'gen_ai.usage.output_tokens': 164,
      'benchdog.gen_ai.cost_usd': 0.0049,
    },
  },
  {
    key: 'job',
    service: 'shop-worker',
    name: 'ReceiptJob perform',
    kind: 'consumer',
    start: 1300,
    ms: 150,
    parent: 'request',
    attributes: { 'messaging.system': 'sidekiq', 'messaging.destination.name': 'mailers' },
  },
]

/** The logs of the story. `at` is in ms after the click; `span` is a key of a span. */
const STORY_LOGS = [
  {
    service: 'shop-api',
    at: 41,
    level: 'INFO',
    body: 'Started POST "/orders" for 203.0.113.7',
    span: 'request',
  },
  {
    service: 'shop-api',
    at: 81,
    level: 'INFO',
    body: 'Order 10482 placed: 3 items, total 128.40 USD',
    span: 'insert',
  },
  {
    service: 'shop-api',
    at: 1217,
    level: 'DEBUG',
    body: 'Order note made by claude-sonnet-4-5 in 1120 ms (976 tokens)',
    span: 'ai',
  },
  {
    service: 'shop-api',
    at: 1281,
    level: 'INFO',
    body: 'Completed 201 Created in 1240ms',
    span: 'request',
  },
  {
    service: 'shop-worker',
    at: 1450,
    level: 'INFO',
    body: 'ReceiptJob done: receipt sent for order 10482',
    span: 'job',
  },
] as const

/** The spans of the story that the replay of the checkout shows. */
export interface CheckoutStory {
  click: string
  order: string
}

/** The checkout story: one trace across the browser, the API and Sidekiq. */
export function seedCheckoutStory(shop: Shop, t0: number): CheckoutStory {
  const ids = new Map<string, string>()
  for (const { key, parent, start, ...span } of STORY_SPANS) {
    const id = shop.span(HERO_TRACE_ID, {
      ...span,
      start: t0 + start,
      ...(parent ? { parent: ids.get(parent)! } : {}),
    })
    ids.set(key, id)
  }
  for (const { span, at, ...log } of STORY_LOGS) {
    shop.log({
      ...log,
      at: t0 + at,
      trace: { traceId: HERO_TRACE_ID, spanId: ids.get(span)! },
    })
  }
  return { click: ids.get('click')!, order: ids.get('fetch')! }
}

/** More traces: each route, some slow, some with errors. */
export function seedRandomTraces(shop: Shop): void {
  for (let i = 0; i < 260; i++) {
    const at = shop.now - 15 * MIN - shop.rand.next() * 6 * DAY
    const traceId = shop.rand.hex(16)
    const shape = shop.rand.next()
    if (shape < 0.55) pageTrace(shop, traceId, at)
    else if (shape < 0.75) jobTrace(shop, traceId, at)
    else if (shape < 0.88) emailTrace(shop, traceId, at)
    else summaryTrace(shop, traceId, at)
  }
}

type Route = (typeof ROUTES)[number]

/** What one page view does: its route, its time, and how it ends. */
interface PageView {
  traceId: string
  at: number
  route: Route
  slow: boolean
  failed: boolean
  ms: number
}

/** A page of the web app, its request, and the work of the API. */
function pageTrace(shop: Shop, traceId: string, at: number): void {
  const { rand } = shop
  const route = rand.pick(ROUTES)
  const slow = rand.next() < 0.08
  const failed = rand.next() < 0.05
  const ms = slow ? rand.int(1800, 4200) : rand.int(40, 260)
  const view: PageView = { traceId, at, route, slow, failed, ms }
  const server = requestSpans(shop, view)
  shop.span(traceId, {
    service: 'shop-api',
    name: `SELECT ${route.route.split('.')[0]}`,
    kind: 'client',
    start: at + 14,
    ms: slow ? ms - 40 : rand.int(2, 20),
    parent: server,
    attributes: { 'db.system': 'postgresql' },
  })
  if (route.route === 'products.show' && rand.next() < 0.6) recommendations(shop, view, server)
  requestLog(shop, view, { traceId, spanId: server })
}

/** The spans of the route, of the fetch and of the action. Gives the id of the action. */
function requestSpans(shop: Shop, { traceId, at, route, failed, ms }: PageView): string {
  const [method, path] = route.api.split(' ') as [string, string]
  const http = {
    'http.request.method': method,
    'http.response.status_code': failed ? 500 : 200,
  }
  const routeSpan = shop.span(traceId, {
    service: 'shop-web',
    name: `route ${route.route}`,
    kind: 'internal',
    start: at,
    ms: ms + 30,
    attributes: { 'route.to': route.route },
  })
  const client = shop.span(traceId, {
    service: 'shop-web',
    name: route.api,
    kind: 'client',
    start: at + 5,
    ms: ms + 10,
    parent: routeSpan,
    attributes: http,
  })
  return shop.span(traceId, {
    service: 'shop-api',
    name: route.action,
    kind: 'server',
    start: at + 10,
    ms,
    parent: client,
    ...(failed ? { error: 'PG::ConnectionBad: connection to server lost' } : {}),
    attributes: { ...http, 'http.route': path },
  })
}

function recommendations(shop: Shop, { traceId, at }: PageView, parent: string): void {
  const spanId = shop.span(traceId, {
    service: 'shop-recs',
    name: 'GET /recommendations',
    kind: 'server',
    start: at + 30,
    ms: shop.rand.int(20, 90),
    parent,
    attributes: { 'http.route': '/recommendations' },
  })
  shop.log({
    service: 'shop-recs',
    at: at + 31,
    level: 'INFO',
    body: `Ranked 24 products for product 42 (model v7)`,
    trace: { traceId, spanId },
  })
}

/** The last log of a request: each failed one, each slow one, and half of the others. */
function requestLog(shop: Shop, { at, route, slow, failed, ms }: PageView, trace: TraceRef): void {
  const end = { service: 'shop-api', at: at + 10 + ms, trace } as const
  if (failed)
    shop.log({ ...end, level: 'ERROR', body: `Completed 500 Internal Server Error in ${ms}ms` })
  else if (slow)
    shop.log({ ...end, level: 'WARN', body: `Slow request: ${route.action} took ${ms}ms` })
  else if (shop.rand.next() < 0.5)
    shop.log({ ...end, level: 'INFO', body: `Completed 200 OK in ${ms}ms` })
}

function jobTrace(shop: Shop, traceId: string, at: number): void {
  const { rand } = shop
  const name = rand.pick([
    'ReceiptJob perform',
    'InventorySyncJob perform',
    'AbandonedCartJob perform',
  ])
  const slow = name === 'InventorySyncJob perform' && rand.next() < 0.3
  const ms = slow ? rand.int(6000, 14000) : rand.int(30, 400)
  const spanId = shop.span(traceId, {
    service: 'shop-worker',
    name,
    kind: 'consumer',
    start: at,
    ms,
    attributes: { 'messaging.system': 'sidekiq' },
  })
  shop.log({
    service: 'shop-worker',
    at: at + ms,
    level: slow ? 'WARN' : 'INFO',
    body: `${name.split(' ')[0]} done in ${ms}ms`,
    trace: { traceId, spanId },
  })
}

function emailTrace(shop: Shop, traceId: string, at: number): void {
  const ms = shop.rand.int(60, 900)
  const failed = shop.rand.next() < 0.1
  const server = shop.span(traceId, {
    service: 'shop-notify',
    name: 'POST /notify',
    kind: 'server',
    start: at,
    ms,
    ...(failed ? { error: 'ETIMEDOUT smtp.example.net:587' } : {}),
    attributes: { 'http.route': '/notify' },
  })
  shop.span(traceId, {
    service: 'shop-notify',
    name: 'smtp send',
    kind: 'client',
    start: at + 5,
    ms: ms - 10,
    parent: server,
    ...(failed ? { error: 'ETIMEDOUT' } : {}),
  })
  const end = failed
    ? ({ level: 'ERROR', body: 'Email send failed: ETIMEDOUT smtp.example.net:587' } as const)
    : ({ level: 'INFO', body: 'Email sent: order_shipped' } as const)
  shop.log({
    service: 'shop-notify',
    at: at + ms,
    ...end,
    trace: { traceId, spanId: server },
  })
}

/** A product summary from a small model, in the Python service. */
function summaryTrace(shop: Shop, traceId: string, at: number): void {
  const { rand } = shop
  const ms = rand.int(300, 1400)
  const parent = shop.span(traceId, {
    service: 'shop-recs',
    name: 'POST /summaries',
    kind: 'server',
    start: at,
    ms: ms + 20,
    attributes: { 'http.route': '/summaries' },
  })
  const input = rand.int(300, 900)
  const output = rand.int(60, 200)
  const failed = rand.next() < 0.06
  const spanId = shop.span(traceId, {
    service: 'shop-recs',
    name: 'chat claude-haiku-4-5',
    kind: 'client',
    start: at + 10,
    ms,
    parent,
    ...(failed ? { error: 'overloaded_error' } : {}),
    attributes: haikuCall(input, output),
  })
  shop.log({
    service: 'shop-recs',
    at: at + ms,
    level: failed ? 'WARN' : 'DEBUG',
    body: failed ? 'Model overloaded, retry in 2s' : `Summary made in ${ms} ms`,
    trace: { traceId, spanId },
  })
}

const haikuCall = (input: number, output: number) => ({
  'gen_ai.operation.name': 'chat',
  'gen_ai.provider.name': 'anthropic',
  'gen_ai.request.model': 'claude-haiku-4-5',
  'gen_ai.response.model': 'claude-haiku-4-5',
  'gen_ai.usage.input_tokens': input,
  'gen_ai.usage.output_tokens': output,
  'benchdog.gen_ai.cost_usd': Math.round((input * 1 + output * 5) / 1000) / 1000,
})
