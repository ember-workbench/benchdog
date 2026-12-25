// The records of the demo shop that are not traces: the web vitals, the events of the experiment,
// the exposures, the events that the events file rejects, and the errors of the issues.
import { otlpAttributes } from '@benchdog-ts/core'

import { DAY, DEPLOY_AGO, HOUR, MIN, generator } from './demo-shop.ts'
import type { Service, Shop } from './demo-shop.ts'
import { ROUTES } from './demo-traces.ts'

/** The issues: an exception type and message, the service, the frame and the breadcrumbs. */
export const ISSUES = [
  {
    fingerprint: 'a3f1c2e4b5d6a7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f70',
    service: 'shop-web' as Service,
    type: 'TypeError',
    message: "Cannot read properties of undefined (reading 'price')",
    stack: (message: string) =>
      `TypeError: ${message}\n    at a (https://shop.example/assets/app-3f9a2c1d.js:1:101)\n    at https://shop.example/assets/vendor-91b2.js:2:4410`,
    path: '/cart',
    weight: 5,
    releases: ['1.1', '1.2'],
  },
  {
    fingerprint: 'b7e2d1c0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2',
    service: 'shop-api' as Service,
    type: 'Stripe::CardError',
    message: 'Your card was declined.',
    stack: (message: string) =>
      `Stripe::CardError: ${message}\n    app/services/payment_service.rb:27:in 'PaymentService#charge'\n    app/controllers/orders_controller.rb:48:in 'OrdersController#create'`,
    path: '/orders',
    weight: 4,
    releases: ['1.1', '1.2'],
  },
  {
    fingerprint: 'c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3',
    service: 'shop-web' as Service,
    type: 'ChunkLoadError',
    message: 'Loading chunk 417 failed.',
    stack: (message: string) =>
      `ChunkLoadError: ${message}\n    at https://shop.example/assets/app-3f9a2c1d.js:1:2210`,
    path: '/products/42',
    weight: 2,
    releases: ['1.2'],
  },
  {
    fingerprint: 'd9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8',
    service: 'shop-api' as Service,
    type: 'ActiveRecord::Deadlocked',
    message: 'PG::TRDeadlockDetected: ERROR:  deadlock detected',
    stack: (message: string) =>
      `ActiveRecord::Deadlocked: ${message}\n    app/models/inventory.rb:27:in 'Inventory.reserve!'\n    app/jobs/inventory_sync_job.rb:9:in 'InventorySyncJob#perform'`,
    path: '/orders',
    weight: 2,
    releases: ['1.1'],
  },
  {
    // The regressed issue: resolved in 1.2 two days ago, and back in 1.2 since then.
    fingerprint: 'e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4',
    service: 'shop-web' as Service,
    type: 'RangeError',
    message: 'Invalid currency code: undefined',
    stack: (message: string) =>
      `RangeError: ${message}\n    at new NumberFormat (<anonymous>)\n    at https://shop.example/assets/app-3f9a2c1d.js:1:3120`,
    path: '/checkout',
    weight: 3,
    releases: ['1.1', '1.2'],
  },
] as const

export const REGRESSED = ISSUES[4]
export const RESOLVED_AGO = 2 * DAY

/** RUM: web vitals and page views (records with `benchdog.kind`, not events). */
export function seedVitals({ now, rand, out }: Shop): void {
  for (let i = 0; i < 24; i++) {
    const at = now - 20 * MIN - rand.next() * 6 * DAY
    const session = `s-${rand.hex(6)}`
    out.log('shop-web', at, {
      attributes: otlpAttributes({
        'benchdog.kind': 'page_view',
        'url.path': rand.pick(ROUTES).path,
        'session.id': session,
      }),
    })
    const vitals = {
      LCP: rand.int(900, 3800),
      CLS: Math.round(rand.next() * 0.3 * 1e4) / 1e4,
      INP: rand.int(40, 420),
    }
    for (const [name, value] of Object.entries(vitals)) {
      out.log('shop-web', at + 4000, {
        attributes: otlpAttributes({
          'benchdog.kind': 'web_vital',
          'web_vital.name': name,
          'web_vital.value': value,
          'session.id': session,
        }),
      })
    }
  }
}

/** The units of the experiment. The even units get `off`. */
const UNITS = 360
const variantOf = (unit: number) => (unit % 2 === 0 ? 'off' : 'on')
const actorOf = (unit: number) => `user:${1000 + unit}`

/** The start of the experiment. */
export const experimentStart = (now: number) => now - 6 * DAY

/** The experiment: exposures of `new-checkout`, then orders and failed payments. */
export function seedExperiment(shop: Shop): void {
  for (let i = 0; i < UNITS; i++) seedUnit(shop, i)
}

function seedUnit(shop: Shop, i: number): void {
  const { rand } = shop
  const who = { actor: actorOf(i), session: `s-${rand.hex(6)}` }
  const variant = variantOf(i)
  const at = experimentStart(shop.now) + 10 * MIN + rand.next() * 5 * DAY
  shop.event({ name: 'page_view', at: at - 3 * MIN, properties: { path: '/cart' }, who })
  shop.event({
    name: 'checkout_started',
    at: at - MIN,
    properties: { cart_value: 100, items: rand.int(1, 5) },
    who,
  })
  shop.event({
    name: 'feature_flag.evaluation',
    at,
    properties: { 'feature_flag.key': 'new-checkout', 'feature_flag.result.variant': variant },
    who,
  })
  // The treatment sells about 4% more for each unit.
  const total = Math.round(rand.normal(variant === 'on' ? 104 : 100, 10) * 100) / 100
  shop.event({
    name: 'order_placed',
    at: at + 2 * MIN,
    properties: { order_id: `o-${20000 + i}`, total, currency: 'USD', items: rand.int(1, 5) },
    who,
  })
  if (rand.next() < 0.04) {
    const properties = { reason: 'card_declined' }
    shop.event({ name: 'payment_failed', at: at + MIN, properties, who })
  }
}

/**
 * Exposures of the last 24 hours (WI-1 of the console API data PRD). Records, not totals: each one
 * is one exposure in a new session. A unit of the experiment keeps its variant, so the results of
 * the experiment do not change. A generator of its own keeps the records after this block the same.
 */
export function seedExposures(shop: Shop): void {
  const recent = generator(20261209)
  const expose = (flag: string, variant: string, who: { actor?: string; anonymousId?: string }) =>
    shop.event({
      name: 'feature_flag.evaluation',
      at: shop.now - 5 * MIN - recent.next() * 23 * HOUR,
      properties: { 'feature_flag.key': flag, 'feature_flag.result.variant': variant },
      who: { ...who, ...anonymous(flag, recent), session: `s-${recent.hex(6)}` },
    })
  for (let i = 0; i < 120; i++) {
    const unit = recent.int(0, UNITS - 1)
    expose('new-checkout', variantOf(unit), { actor: actorOf(unit) })
  }
  for (let i = 0; i < 40; i++) expose('search-v2', 'on', {})
}

/** The visitors of the search have no user id. */
const anonymous = (flag: string, recent: Shop['rand']) =>
  flag === 'search-v2' ? { anonymousId: `anon-${recent.hex(4)}` } : {}

/** Anonymous page views, and events that the events file rejects. */
export function seedPageViews(shop: Shop): void {
  const { now, rand, out } = shop
  for (let i = 0; i < 180; i++) {
    shop.event({
      name: 'page_view',
      at: now - 30 * MIN - rand.next() * 6 * DAY,
      properties: { path: rand.pick(ROUTES).path },
      who: { anonymousId: `anon-${rand.hex(4)}` },
    })
  }
  const reject = (name: string, reason: string, count: number) => {
    for (let i = 0; i < count; i++) {
      out.log('shop-web', now - rand.next() * 5 * DAY, {
        eventName: name,
        attributes: otlpAttributes({ 'benchdog.reject': reason }),
      })
    }
  }
  reject('order_placed', 'REQUIRED /total', 4)
  reject('checkout_started', 'TYPE /items', 2)
}

type DemoIssue = (typeof ISSUES)[number]

const breadcrumbs = (path: string) =>
  JSON.stringify([
    'navigate /products',
    'click [data-test-add-to-cart]',
    'POST /cart/items 201',
    `navigate ${path}`,
    'state checkout: cart editing',
    'state checkout: payment submitting',
  ])

/** The attributes of an error record of an issue. */
export const exceptionOf = (issue: DemoIssue) => ({
  'exception.type': issue.type,
  'exception.message': issue.message,
  'exception.stacktrace': issue.stack(issue.message),
  'benchdog.fingerprint': issue.fingerprint,
})

/** Errors: 5 issues in 2 releases, one regressed. */
export function seedIssues(shop: Shop): void {
  for (const issue of ISSUES) {
    for (let i = 0; i < issue.weight * 4; i++) seedError(shop, issue, errorTime(shop, issue, i))
  }
}

/** Each error is older than the checkout story, so that story is the newest trace. */
function errorTime({ now, rand }: Shop, issue: DemoIssue, i: number): number {
  if (issue === REGRESSED) {
    // The regressed issue: errors before the resolve, and 3 errors after it.
    return i >= issue.weight * 4 - 3
      ? now - 15 * MIN - rand.next() * (RESOLVED_AGO - HOUR)
      : now - RESOLVED_AGO - HOUR - rand.next() * 3 * DAY
  }
  return issue.releases[i % issue.releases.length]! === '1.2'
    ? now - 15 * MIN - rand.next() * (DEPLOY_AGO - HOUR)
    : now - DEPLOY_AGO - HOUR - rand.next() * (2.5 * DAY)
}

/** One error record, with the span of the error, so that the issue page shows its trace. */
function seedError(shop: Shop, issue: DemoIssue, at: number): void {
  const { rand } = shop
  const traceId = rand.hex(16)
  const web = issue.service === 'shop-web'
  const body = `${issue.type}: ${issue.message}`
  const spanId = shop.span(traceId, {
    service: issue.service,
    name: web ? `route ${issue.path.split('/')[1]}` : 'OrdersController#create',
    kind: web ? 'internal' : 'server',
    start: at - rand.int(20, 200),
    ms: rand.int(220, 400),
    error: body,
  })
  shop.log({
    service: issue.service,
    at,
    level: 'ERROR',
    body,
    trace: { traceId, spanId },
    attributes: {
      ...exceptionOf(issue),
      'url.path': issue.path,
      ...(web ? { 'benchdog.breadcrumbs': breadcrumbs(issue.path) } : {}),
    },
  })
}
