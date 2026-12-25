// The Observe data of the live demo: a small shop with a browser app, a Rails API, Sidekiq, a
// Python service and a Node service. All times are relative to now, in the last 6 days. A seeded
// random generator makes the same data on each load, so the tests are stable.
import { MemoryObserveStore } from '@benchdog-ts/observe'

import {
  seedExperiment,
  seedExposures,
  seedIssues,
  seedPageViews,
  seedVitals,
} from './demo-events.ts'
import { seedFailedOrder } from './demo-failed-order.ts'
import { seedObserveConfig } from './demo-observe-config.ts'
import { DEPLOY_AGO, ENV, HOUR, MIN, Shop } from './demo-shop.ts'
import { seedCheckoutStory, seedRandomTraces } from './demo-traces.ts'

export { CARD_ERROR_FINGERPRINT, FAILED_TRACE_ID } from './demo-failed-order.ts'
export { HERO_TRACE_ID } from './demo-traces.ts'

/** The code of the checkout page: line 88 throws the card error (the Errors tab shows it). */
const CHECKOUT_SOURCE = Array.from({ length: 100 }, (_, i) => {
  const line = i + 1
  if (line === 84) return 'export async function placeOrder(body: string) {'
  if (line === 85) return "  const res = await fetch('/orders', { method: 'POST', body })"
  if (line === 86) return '  if (!res.ok) {'
  if (line === 87) return '    const { code, message } = await res.json()'
  if (line === 88) return '    throw new CardError(message, { code })'
  if (line === 89) return '  }'
  return `// checkout.ts line ${line}`
}).join('\n')

/**
 * The source map of `assets/app-3f9a2c1d.js`: column 101 of line 1 is `renderCart` at
 * `src/cart.ts:10:3`, and column 205 is `placeOrder` at `app/checkout/checkout.ts:88:11`.
 */
const CART_MAP = JSON.stringify({
  version: 3,
  sources: ['src/cart.ts', 'app/checkout/checkout.ts'],
  sourcesContent: [
    Array.from({ length: 20 }, (_, i) => `// cart.ts line ${i + 1}`).join('\n'),
    CHECKOUT_SOURCE,
  ],
  names: ['renderCart', 'placeOrder'],
  mappings: 'oGASEA,wGC8EQC',
})

/** Builds the Observe store and the Observe config store of the demo. */
export async function seedObserve(now = Date.now()) {
  const shop = new Shop(now)
  const t0 = now - 6 * MIN
  // The order of the steps is the order of the random data.
  const story = seedCheckoutStory(shop, t0)
  seedRandomTraces(shop)
  seedVitals(shop)
  seedExperiment(shop)
  seedExposures(shop)
  seedPageViews(shop)
  seedIssues(shop)
  seedFailedOrder(shop, t0, story)

  const store = new MemoryObserveStore()
  shop.out.into(store)
  await seedConsent(store, now)
  await store.putSourceMap(ENV, {
    release: '1.2',
    file: 'assets/app-3f9a2c1d.js',
    map: CART_MAP,
    uploadedAt: new Date(now - DEPLOY_AGO).toISOString(),
  })
  return { store, config: await seedObserveConfig(now) }
}

/** The consent log: three choices. */
async function seedConsent(store: MemoryObserveStore, now: number): Promise<void> {
  const choices = [
    { analytics: true, marketing: false, replay: true },
    { analytics: true, marketing: true, replay: true },
    { analytics: false, marketing: false, replay: false },
  ]
  for (const [i, choice] of choices.entries()) {
    const user = `user:${1042 + i * 7}`
    await store.recordConsent({
      environment: ENV,
      at: new Date(now - (i + 1) * 9 * HOUR).toISOString(),
      subject: user,
      actor: user,
      anonymousId: `anon-${i}c4e`,
      choice,
      gpc: i === 2,
      version: '2026-11',
    })
  }
}
