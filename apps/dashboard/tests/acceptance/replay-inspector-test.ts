import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import { heroReplayEvents } from 'benchdog-dashboard/demo-replay'
import { ReplayIndex } from 'benchdog-dashboard/replay-index'
import type ApiService from 'benchdog-dashboard/services/api'
import { auditA11y, setupBackend } from '../helpers.ts'
import { DashboardPageHarness } from '../harnesses/observe.ts'
import {
  ingestHeroError,
  ingestHeroSession,
  ingestOrderTrace,
  ingestReplay,
} from '../replay-fixture.ts'

const page = () => new DashboardPageHarness(ember())
const inspector = () => page().inspector()
const player = () => page().player()

/** Lines 1 to 100 of checkout.ts: line 88 throws. Column 101 of the bundle is 88:11. */
const CHECKOUT_SOURCE = Array.from({ length: 100 }, (_, i) => {
  const line = i + 1
  if (line === 85) return "  const res = await fetch('/orders', { method: 'POST', body })"
  if (line === 86) return '  if (!res.ok) {'
  if (line === 87) return '    const { code, message } = await res.json()'
  if (line === 88) return '    throw new CardError(message, { code })'
  if (line === 89) return '  }'
  return `// line ${line}`
}).join('\n')

// Phase 31c, WI-6: the inspector of the Replay Inspector PRD (FR-6 to FR-11, NFR-1, NFR-4, NFR-6).
module('Acceptance | replay inspector', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('the Activity tab lists the events by Harnessed selector, and follows the playhead', async function (assert) {
    ingestHeroSession(backend().observe)
    await visit('/replays/replay-checkout?t=56.4')
    await inspector().openTab().should.equal('Activity')
    await inspector()
      .rows('Activity')
      .should.include('00:53.0 Click [data-test-place-order] → 2 requests Open trace')
    await inspector().rows('Activity').should.include('00:56.4 State checkout: paying.failed')
    await inspector().currentRow('Activity').should.equal('00:56.4 State checkout: paying.failed')
    await inspector()
      .futureRows('Activity')
      .should.include('00:58.2 Rage click [data-test-place-order] × 5')
    await inspector().follow().should.be.true()
    await inspector().scrollGrid('Activity')
    await inspector().follow().should.be.false()
    await auditA11y(assert)
  })

  test('a row click or Enter on a row seeks the player (FR-4, FR-6)', async function () {
    ingestHeroSession(backend().observe)
    await visit('/replays/replay-checkout')
    await inspector().clickRow('Activity', 'event', 'Click [data-test-place-order] → 2 requests')
    await player().time().should.equal('00:53.0 / 01:42.0')
    await inspector().pressInRow('Activity', 'event', 'State checkout: paying.failed', 'Enter')
    await player().time().should.equal('00:56.4 / 01:42.0')
    await page()
      .url()
      .should.match(/tab=activity/)
  })

  test('the inspector tabs follow the APG keys (NFR-4)', async function () {
    ingestHeroSession(backend().observe)
    await visit('/replays/replay-checkout')
    await inspector()
      .tabs()
      .should.eql(['Activity 21', 'Console 5', 'Network 6', 'Errors 1', 'Elements', 'Info'])
    await inspector().pressOnTab('ArrowRight')
    await inspector().openTab().should.equal('Console')
    await inspector().focusedTab().should.equal('Console')
    await inspector().pressOnTab('End')
    await inspector().openTab().should.equal('Info')
  })

  test('the Console tab filters by level, and shows an object as a tree (FR-7)', async function (assert) {
    ingestHeroSession(backend().observe)
    await visit('/replays/replay-checkout?tab=console')
    await inspector().grid('Console').rowCount().should.equal(5)
    await inspector().chip('Errors 1')
    await inspector()
      .rows('Console')
      .should.eql([
        '00:56.4 error Uncaught (in promise) CardError: Your card was declined. checkout.ts:88:11',
      ])
    await inspector().chip('All')
    await inspector().clickRow('Console', 'time', '00:00.5')
    await inspector()
      .textOf('console-detail')
      .should.match(/step: "address".*items: 3/)
    await auditA11y(assert)
  })

  test('the Network tab filters by status, and shows the backend trace of a request (FR-8)', async function (assert) {
    const start = ingestHeroSession(backend().observe)
    ingestOrderTrace(backend().observe, start)
    await visit('/replays/replay-checkout?tab=network')
    await inspector().search('Filter requests', 'status:402')
    await inspector().grid('Network').column('name').should.eql(['/orders'])
    await inspector().clickRow('Network', 'name', '/orders')
    await inspector().detailTab('Payload')
    await inspector()
      .detail()
      .should.equal('Not recorded: the URL is not on the network allow list')
    await inspector().detailTab('Trace')
    await inspector()
      .traceSpans()
      .should.eql([
        'click [data-test-place-order]',
        'POST /orders',
        'OrdersController#create',
        'Stripe charge',
      ])
    await inspector()
      .detail()
      .should.match(/Stripe::CardError: Your card was declined\./)
    await inspector()
      .detail()
      .should.match(/new-checkout = two-step/)
    await auditA11y(assert)
  })

  test('the Trace tab follows the selected request, and says when the trace did not load', async function (assert) {
    const start = ingestHeroSession(backend().observe)
    ingestOrderTrace(backend().observe, start)
    await visit('/replays/replay-checkout?tab=network')
    await inspector().clickRow('Network', 'name', '/orders')
    await inspector().detailTab('Trace')
    await inspector().traceSpans().should.have.length(4)

    // A link selects another request with a trace, with no click in the grid.
    const other = new ReplayIndex(heroReplayEvents(start)).network.find(
      r => r.traceId && !r.text.includes('/orders'),
    )!
    const api = this.owner.lookup('service:api') as ApiService
    api.trace = () => Promise.reject(new Error('Down'))
    await visit(`/replays/replay-checkout?tab=network&row=${other.id}`)
    await inspector().traceSpans().should.eql([])
    assert.dom('[data-test-trace-note]').hasText('The trace could not be loaded.')
  })

  test('a click on the Trace tab loads a trace again when it did not load', async function (assert) {
    const start = ingestHeroSession(backend().observe)
    ingestOrderTrace(backend().observe, start)
    const api = this.owner.lookup('service:api') as ApiService
    const trace = api.trace
    api.trace = () => Promise.reject(new Error('Down'))
    await visit('/replays/replay-checkout?tab=network')
    await inspector().clickRow('Network', 'name', '/orders')
    await inspector().detailTab('Trace')
    assert.dom('[data-test-trace-note]').hasText('The trace could not be loaded.')
    api.trace = trace
    await inspector().detailTab('Trace')
    await inspector().traceSpans().should.have.length(4)
  })

  test('a request of 20 days ago keeps its row, and its Trace tab says why there is no trace (NFR-6)', async function () {
    ingestHeroSession(backend().observe, Date.now() - 20 * 86_400_000)
    await visit('/replays/replay-checkout?tab=network')
    await inspector().grid('Network').rowCount().should.equal(6)
    await inspector().clickRow('Network', 'name', '/orders')
    await inspector().detailTab('Trace')
    await inspector().detail().should.equal('The trace is older than the trace retention (14 days)')
    await inspector().open('Console')
    await inspector().grid('Console').rowCount().should.equal(5)
  })

  test('the Errors tab shows the stack and the code of the frame with the source map (FR-9)', async function (assert) {
    const start = ingestHeroSession(backend().observe)
    ingestHeroError(backend().observe, start)
    await visit('/replays/replay-checkout?tab=errors')
    await inspector().clickRow('Errors', 'time', '00:56.4')
    await inspector().textOf('no-source-map').should.equal('No source map for release 2026.12.4')
    await inspector().textOf('frames').should.equal('at a assets/app-3f9a2c1d.js:1:101')
    await backend().observe.putSourceMap('development', {
      release: '2026.12.4',
      file: 'assets/app-3f9a2c1d.js',
      map: JSON.stringify({
        version: 3,
        sources: ['app/checkout/checkout.ts'],
        sourcesContent: [CHECKOUT_SOURCE],
        names: ['placeOrder'],
        mappings: 'oGAuFUA',
      }),
      uploadedAt: new Date().toISOString(),
    })
    await visit('/replays/replay-checkout?tab=errors&t=1')
    await inspector().clickRow('Errors', 'time', '00:56.4')
    await inspector().textOf('frames').should.equal('at placeOrder app/checkout/checkout.ts:88:11')
    await inspector()
      .code()
      .should.eql([
        " 85 const res = await fetch('/orders', { method: 'POST', body })",
        ' 86 if (!res.ok) {',
        ' 87 const { code, message } = await res.json()',
        '>88 throw new CardError(message, { code })',
        ' 89 }',
      ])
    await auditA11y(assert)
  })

  test('the Info tab shows the person, the browser and the flags with their experiments (FR-11)', async function () {
    ingestHeroSession(backend().observe)
    await visit('/replays/replay-checkout?tab=info')
    await inspector().pairs('info').should.include('Browser: Chrome 131 on macOS 15')
    await inspector().pairs('info').should.include('Session: s-81c2 · 3 page loads')
    await inspector().pairs('info').should.include('Person: user:1042')
    await inspector()
      .pairs('flags')
      .should.eql(['new-checkout: two-step (experiment Checkout steps)', 'price-badges: true'])
  })

  test('a replay of an older SDK has Activity from the rrweb events, and says why Console is empty', async function () {
    const start = Date.now() - 3_600_000
    const old = heroReplayEvents(start).filter(e => ![5, 6].includes((e as { type: number }).type))
    ingestReplay(backend().observe, 'old-sdk', old)
    await visit('/replays/old-sdk')
    await inspector().rows('Activity').should.include('00:53.0 Click [data-test-place-order]')
    await inspector()
      .rows('Activity')
      .should.include('00:18.3 Input [data-test-card-number] · value masked')
    await inspector().open('Console')
    await inspector()
      .textOf('empty')
      .should.equal(
        'This replay was recorded by an SDK before 0.6. It has no console or network data.',
      )
  })

  test('the Network grid of 10,000 requests puts fewer than 100 rows in the DOM (NFR-1)', async function () {
    const start = Date.now() - 3_600_000
    const events = [
      ...heroReplayEvents(start),
      ...Array.from({ length: 10_000 }, (_, i) => ({
        type: 5,
        timestamp: start + 1000 + i * 9,
        data: {
          tag: 'benchdog',
          payload: {
            kind: 'request',
            method: 'GET',
            url: `https://shop.example/api/items/${i}`,
            status: 200,
            start: start + 1000 + i * 9,
            duration: 5,
            requestSize: 0,
            responseSize: 10,
            initiator: 'fetch',
            detail: 'not-allowed',
          },
        },
      })),
    ]
    ingestReplay(backend().observe, 'busy', events)
    await visit('/replays/busy?tab=network')
    await inspector().grid('Network').rowCount().should.equal(10_006)
    await inspector().grid('Network').renderedRowCount().should.be.below(100)
  })
})
