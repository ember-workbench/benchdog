// The failed order of the checkout story, and its session replay (Phase 31c). The user clicks "Place
// order" at 00:53.0 of the replay: POST /orders fails with 402, because Stripe declines the card.
// At 01:28.0 the user tries again, and the checkout story works. The spans have fixed ids, so the
// seeded random data of the demo does not change.
import { ISSUES, exceptionOf } from './demo-events.ts'
import {
  HERO_SESSION,
  HERO_SIDE_TRACES,
  RAGE_CLICKS,
  heroReplayEvents,
  pageLoadEvents,
  rageClickTrace,
  replayRecords,
} from './demo-replay.ts'
import { code } from './demo-shop.ts'
import type { Shop, SpanInput, TraceRef } from './demo-shop.ts'
import { PAYMENT_DECLINED_FRAMES } from './demo-trace.ts'
import { HERO_REPLAY, HERO_TRACE_ID } from './demo-traces.ts'
import type { CheckoutStory } from './demo-traces.ts'

/** The trace of the failed order of the checkout story (the replay at 00:53.0). */
export const FAILED_TRACE_ID = '7bf92f3577b34da6a3ce929d0e0e4736'
/** The issue of the card error of the page, with the replay. */
export const CARD_ERROR_FINGERPRINT =
  'f1c9a7e5d3b1f9e7c5a3b1d9f7e5c3a1b9d7f5e3c1a9b7d5f3e1c9a7b5d3f1e9'

const onReplay = (id: string) => ({ 'benchdog.replay': true, 'benchdog.replay.id': id })
const ON_REPLAY = onReplay(HERO_REPLAY)

const CLICK_SPAN = '7a00000000000001'
const ORDER_SPAN = '7a00000000000002'
const CREATE_SPAN = '7a00000000000003'
const CHARGE_SPAN = '7a00000000000004'
const PAYMENT_SPAN = '7a00000000000005'

/**
 * The spans of the failed order, in order. `start` is in seconds of the replay. The work of the
 * API (WI-15 of the code links PRD) is 16 spans in 5 services and the Stripe API, each server
 * span with its code origin. The last span is the Stripe token request of the order trace.
 */
const FAILED_SPANS: (SpanInput & { spanId: string })[] = [
  {
    spanId: CLICK_SPAN,
    service: 'shop-web',
    name: 'click [data-test-place-order]',
    kind: 'internal',
    start: 53.0,
    ms: 3500,
    attributes: {
      'feature_flag.new-checkout': 'two-step',
      ...ON_REPLAY,
      ...code('placeOrder', 'app/checkout/checkout.ts', 84),
    },
  },
  {
    spanId: ORDER_SPAN,
    service: 'shop-web',
    name: 'POST /orders',
    kind: 'client',
    start: 55.1,
    ms: 1290,
    parent: CLICK_SPAN,
    error: 'HTTP 402',
    attributes: {
      'http.request.method': 'POST',
      'url.full': 'https://shop.example/orders',
      'http.response.status_code': 402,
      ...ON_REPLAY,
    },
  },
  {
    spanId: CREATE_SPAN,
    service: 'shop-api',
    name: 'OrdersController#create',
    kind: 'server',
    start: 55.12,
    ms: 1250,
    parent: ORDER_SPAN,
    error: 'Stripe::CardError',
    attributes: {
      'http.request.method': 'POST',
      'http.route': '/orders',
      'http.response.status_code': 402,
      'feature_flag.new-checkout': 'two-step',
      ...code('OrdersController#create', 'app/controllers/orders_controller.rb', 43),
    },
  },
  {
    spanId: PAYMENT_SPAN,
    service: 'shop-api',
    name: 'PaymentService.charge',
    kind: 'internal',
    start: 55.19,
    ms: 1115,
    parent: CREATE_SPAN,
    error: 'PaymentDeclined',
    attributes: code('PaymentService#charge', 'app/services/payment_service.rb', 20),
  },
  {
    spanId: '7a00000000000006',
    service: 'shop-api',
    name: 'SELECT products',
    kind: 'client',
    start: 55.13,
    ms: 9,
    parent: CREATE_SPAN,
    attributes: {
      'db.system.name': 'postgresql',
      'db.query.text': 'SELECT * FROM products WHERE id IN ($1, $2)',
    },
  },
  {
    spanId: '7a00000000000007',
    service: 'shop-api',
    name: 'GET /recs',
    kind: 'client',
    start: 55.14,
    ms: 48,
    parent: CREATE_SPAN,
    attributes: { 'http.request.method': 'GET', 'http.response.status_code': 200 },
  },
  {
    spanId: '7a00000000000008',
    service: 'shop-recs',
    name: 'GET /recs',
    kind: 'server',
    start: 55.143,
    ms: 42,
    parent: '7a00000000000007',
    attributes: {
      'http.route': '/recs',
      ...code('recommendations', 'recs/api.py', 31),
    },
  },
  {
    spanId: '7a00000000000009',
    service: 'shop-recs',
    name: 'redis GET',
    kind: 'client',
    start: 55.145,
    ms: 3,
    parent: '7a00000000000008',
    attributes: { 'db.system.name': 'redis' },
  },
  {
    spanId: '7a0000000000000a',
    service: 'shop-recs',
    name: 'SELECT similar_items',
    kind: 'client',
    start: 55.15,
    ms: 32,
    parent: '7a00000000000008',
    attributes: { 'db.system.name': 'postgresql' },
  },
  {
    spanId: '7a0000000000000b',
    service: 'shop-api',
    name: 'INSERT audit_log',
    kind: 'client',
    start: 56.33,
    ms: 8,
    parent: CREATE_SPAN,
    attributes: { 'db.system.name': 'postgresql' },
  },
  {
    spanId: '7a0000000000000c',
    service: 'shop-api',
    name: 'PaymentFailedJob send',
    kind: 'producer',
    start: 56.34,
    ms: 3,
    parent: CREATE_SPAN,
    attributes: { 'messaging.system': 'sidekiq' },
  },
  {
    spanId: '7a0000000000000d',
    service: 'shop-worker',
    name: 'PaymentFailedJob process',
    kind: 'consumer',
    start: 56.4,
    ms: 150,
    parent: '7a0000000000000c',
    attributes: {
      'messaging.system': 'sidekiq',
      ...code('PaymentFailedJob#perform', 'app/jobs/payment_failed_job.rb', 12),
    },
  },
  {
    spanId: '7a0000000000000e',
    service: 'shop-worker',
    name: 'POST /email',
    kind: 'client',
    start: 56.46,
    ms: 70,
    parent: '7a0000000000000d',
    attributes: { 'http.request.method': 'POST', 'http.response.status_code': 202 },
  },
  {
    spanId: '7a0000000000000f',
    service: 'shop-notify',
    name: 'POST /email',
    kind: 'server',
    start: 56.465,
    ms: 60,
    parent: '7a0000000000000e',
    attributes: { 'http.route': '/email', ...code('sendEmail', 'src/routes/email.ts', 22) },
  },
  {
    spanId: CHARGE_SPAN,
    service: 'shop-api',
    name: 'Stripe charge',
    kind: 'client',
    start: 55.2,
    ms: 1100,
    parent: PAYMENT_SPAN,
    error: 'card_declined',
    attributes: { 'server.address': 'api.stripe.com', 'http.response.status_code': 402 },
  },
  {
    spanId: HERO_SIDE_TRACES.stripeSpan,
    service: 'shop-web',
    name: 'POST api.stripe.com/v1/tokens',
    kind: 'client',
    start: 55.0,
    ms: 320,
    parent: CLICK_SPAN,
    attributes: { 'http.request.method': 'POST', 'http.response.status_code': 200, ...ON_REPLAY },
  },
]

/** Seconds of the replay as a time. */
const clockOf = (replayStart: number) => (seconds: number) =>
  replayStart + Math.round(seconds * 1000)

/** Adds the failed order, its logs and the replays of its session. `t0`: the order that works. */
export function seedFailedOrder(shop: Shop, t0: number, story: CheckoutStory): void {
  const replayStart = t0 - 88_000
  const at = clockOf(replayStart)
  for (const { spanId, start, ...span } of FAILED_SPANS)
    shop.fixedSpan(spanId, { ...span, start: at(start) }, FAILED_TRACE_ID)
  seedSideTraces(shop, at)
  seedFailedLogs(shop, at)
  seedReplays(shop, replayStart, story)
}

/**
 * The other traces of the hero replay that the sampler kept: each "Open trace" of the replay is
 * on, but "Edit card" (FR-16).
 */
function seedSideTraces(shop: Shop, at: (seconds: number) => number): void {
  const click = (name: string, trace: TraceRef, start: number, ms: number) =>
    shop.fixedSpan(
      trace.spanId,
      { service: 'shop-web', name, kind: 'internal', start, ms, attributes: ON_REPLAY },
      trace.traceId,
    )
  sideRequest(shop, HERO_SIDE_TRACES.cart, {
    name: 'GET /cart',
    route: 'CartsController#show',
    start: at(0.4),
    ms: 88,
  })
  sideRequest(shop, HERO_SIDE_TRACES.quote, {
    name: 'POST /checkout/quote',
    route: 'QuotesController#create',
    start: at(21.2),
    ms: 143,
  })
  click('click [data-test-address]', HERO_SIDE_TRACES.address, at(9.1), 120)
  for (const t of RAGE_CLICKS) click('click [data-test-place-order]', rageClickTrace(t), at(t), 30)
}

/** A request of the page and the action of the API. */
function sideRequest(
  shop: Shop,
  { traceId, spanId }: TraceRef,
  { name, route, start, ms }: { name: string; route: string; start: number; ms: number },
): void {
  shop.fixedSpan(
    spanId,
    {
      service: 'shop-web',
      name,
      kind: 'client',
      start,
      ms,
      attributes: { 'http.response.status_code': 200, ...ON_REPLAY },
    },
    traceId,
  )
  shop.fixedSpan(
    `${spanId.slice(0, 15)}2`,
    {
      service: 'shop-api',
      name: route,
      kind: 'server',
      start: start + 6,
      ms: ms - 12,
      parent: spanId,
      attributes: { 'http.response.status_code': 200 },
    },
    traceId,
  )
}

const DECLINED = ISSUES[1]

/** The logs of the failed order. `at` is in seconds of the replay. */
const FAILED_LOGS = [
  {
    service: 'shop-api',
    at: 56.31,
    level: 'ERROR',
    body: `${DECLINED.type}: ${DECLINED.message}`,
    spanId: CHARGE_SPAN,
    attributes: {
      ...exceptionOf(DECLINED),
      'benchdog.frames': JSON.stringify(PAYMENT_DECLINED_FRAMES),
      'url.path': '/orders',
      ...code('PaymentService#charge', 'app/services/payment_service.rb', 27),
    },
  },
  {
    service: 'shop-api',
    at: 55.125,
    level: 'INFO',
    body: 'Started POST "/orders" for 203.0.113.7',
    spanId: CREATE_SPAN,
    attributes: code('OrdersController#create', 'app/controllers/orders_controller.rb', 43),
  },
  {
    service: 'shop-api',
    at: 56.28,
    level: 'WARN',
    body: 'Card declined for order 10481',
    spanId: PAYMENT_SPAN,
    attributes: code('PaymentService#charge', 'app/services/payment_service.rb', 26),
  },
  {
    // The error of the page, with the replay id: "Watch the replay" of its issue opens at 00:51.4.
    service: 'shop-web',
    at: 56.4,
    level: 'ERROR',
    body: 'CardError: Your card was declined.',
    spanId: ORDER_SPAN,
    attributes: {
      'exception.type': 'CardError',
      'exception.message': 'Your card was declined.',
      'exception.stacktrace':
        'CardError: Your card was declined.\n    at b (https://shop.example/assets/app-3f9a2c1d.js:1:205)',
      'benchdog.fingerprint': CARD_ERROR_FINGERPRINT,
      'benchdog.replay.id': HERO_REPLAY,
      'url.path': '/checkout',
    },
  },
] as const

function seedFailedLogs(shop: Shop, at: (seconds: number) => number): void {
  for (const { spanId, ...log } of FAILED_LOGS)
    shop.log({ ...log, at: at(log.at), trace: { traceId: FAILED_TRACE_ID, spanId } })
}

/** A page load of the session with one request that the sampler kept (FR-16). */
interface PageLoad {
  replayId: string
  start: number
  url: string
  title: string
  page: number
  api: { url: string; route: string; n: number }
}

/** The events of a page load, and the two spans of its request. */
function pageLoad(shop: Shop, { replayId, start, url, title, page, api }: PageLoad): unknown[] {
  const traceId = `${api.n}af7651916cd43dd8448eb211c80319d`
  const spanId = `${api.n}000000000000001`
  const at = start + 400
  shop.fixedSpan(
    spanId,
    {
      service: 'shop-web',
      name: `GET ${new URL(api.url).pathname}`,
      kind: 'client',
      start: at,
      ms: 120,
      attributes: { 'http.response.status_code': 200, ...onReplay(replayId) },
    },
    traceId,
  )
  shop.fixedSpan(
    `${api.n}000000000000002`,
    {
      service: 'shop-api',
      name: api.route,
      kind: 'server',
      start: at + 8,
      ms: 100,
      parent: spanId,
      attributes: { 'http.response.status_code': 200 },
    },
    traceId,
  )
  return pageLoadEvents(start, url, page, title, { url: api.url, traceId, spanId })
}

/** The session replays: the 3 page loads of session s-81c2. */
function seedReplays(shop: Shop, replayStart: number, story: CheckoutStory): void {
  const product = pageLoad(shop, {
    replayId: 'replay-product',
    start: replayStart - 120_000,
    url: 'https://shop.example/products/oak-desk',
    title: 'Oak desk',
    page: 1,
    api: {
      url: 'https://shop.example/api/products/oak-desk',
      route: 'ProductsController#show',
      n: 1,
    },
  })
  const orders = pageLoad(shop, {
    replayId: 'replay-orders',
    start: replayStart + 103_000,
    url: 'https://shop.example/account/orders',
    title: 'Your orders',
    page: 3,
    api: { url: 'https://shop.example/api/orders', route: 'OrdersController#index', n: 2 },
  })
  const hero = heroReplayEvents(replayStart, {
    trace: FAILED_TRACE_ID,
    clickSpan: CLICK_SPAN,
    orderSpan: ORDER_SPAN,
    success: { trace: HERO_TRACE_ID, clickSpan: story.click, orderSpan: story.order },
  })
  logReplay(shop, 'replay-product', product, 1)
  logReplay(shop, HERO_REPLAY, hero, 2)
  logReplay(shop, 'replay-orders', orders, 3)
}

function logReplay(shop: Shop, id: string, events: unknown[], page: number): void {
  const session = { session: HERO_SESSION, user: 'user:1042', anonymousId: 'anon-7f3a' }
  for (const record of replayRecords(id, events, { ...session, page })) {
    shop.out.log('shop-web', Number(BigInt(record.timeUnixNano) / 1_000_000n), {
      eventName: record.eventName,
      body: record.body,
      attributes: record.attributes,
    })
  }
}
