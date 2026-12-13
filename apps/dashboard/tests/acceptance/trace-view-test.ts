import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { currentURL, visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import {
  DEMO_TRACE_ID,
  demoSpanId,
  demoTraceLogs,
  demoTraceOtlp,
  demoTraceSpans,
} from 'benchdog-dashboard/demo-trace'
import { auditA11y, setupBackend } from '../helpers.ts'
import { TraceViewHarness } from '../harnesses/trace.ts'

const view = () => new TraceViewHarness(ember())
const CHARGE = demoSpanId('a9')

// Phase 31d, WI-8: the trace page shell (FR-1, FR-5 of the code links PRD).
module('Acceptance | trace view', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  hooks.beforeEach(function () {
    // The trace started one minute ago, so the log search of the trace day finds its logs.
    const start = Date.now() - 60_000
    const otlp = demoTraceOtlp(
      demoTraceSpans(DEMO_TRACE_ID, start),
      demoTraceLogs(DEMO_TRACE_ID, start),
      'development',
    )
    backend().observe.ingestTraces(otlp.traces)
    backend().observe.ingestLogs(otlp.logs)
  })

  test('the header and the service legend (FR-1)', async function (assert) {
    await visit(`/traces/${DEMO_TRACE_ID}`)
    await view().title().should.equal('POST /orders')
    await view().titleService().should.equal('shop-web')
    await view().status().should.equal('402 · 4 error spans')
    await view().facts().should.include('1.05 s total')
    await view().facts().should.include('15 spans')
    await view().facts().should.include('6 services')
    await view().facts().should.include('Release 1.2 (3f9a2c1)')
    await view()
      .commitLink()
      .should.equal('https://github.com/alder/shop/commit/3f9a2c1d8e7b6a5c4d3e2f1a0b9c8d7e6f5a4b3c')
    await view().facts().should.include('user:1042')
    await view()
      .legend()
      .should.eql([
        'api.stripe.com 63%',
        'shop-web 9%',
        'shop-worker 8%',
        'shop-api 8%',
        'shop-recs 6%',
        'shop-notify 6%',
      ])
    await auditA11y(assert)
  })

  test('the span panel shows the selected span, and the URL keeps it (FR-5)', async function (assert) {
    await visit(`/traces/${DEMO_TRACE_ID}?span=${CHARGE}`)
    const panel = view().panel()
    await panel.name().should.equal('PaymentService.charge')
    await panel
      .summary()
      .should.equal('shop-api · internal · 725 ms (self 35 ms) · starts at 135 ms · Error')
    await panel.tabs().should.eql(['Overview', 'Attributes 4', 'Errors 1', 'Logs 2'])
    await panel
      .sections()
      .should.eql(['Code origin', 'Exception', 'Logs of this span', 'Attributes'])
    await panel.origin().should.equal('PaymentService#charge app/services/payment_service.rb:18')
    await panel.exception().should.equal('PaymentDeclined: card_declined')
    await panel
      .logs()
      .should.eql(['WARN Card declined for order 10481', 'ERROR PaymentDeclined: card_declined'])
    await auditA11y(assert)
    await view().pick('POST /v1/payment_intents')
    await panel.name().should.equal('POST /v1/payment_intents')
    await panel
      .summary()
      .should.equal(
        'api.stripe.com · client · 690 ms (self 690 ms) · starts at 140 ms · from shop-api · Error',
      )
    assert.strictEqual(currentURL(), `/traces/${DEMO_TRACE_ID}?span=${demoSpanId('aa')}`)
  })

  test('a span with no code origin, no error and no logs shows its attributes only (FR-5)', async function () {
    await visit(`/traces/${DEMO_TRACE_ID}?span=${demoSpanId('a4')}`)
    await view().panel().sections().should.eql(['Attributes'])
    await view().panel().tabs().should.eql(['Overview', 'Attributes 2', 'Errors 0', 'Logs 0'])
  })

  test('the attributes in groups by prefix (FR-5)', async function () {
    await visit(`/traces/${DEMO_TRACE_ID}?span=${CHARGE}`)
    await view().panel().open('Attributes')
    await view()
      .panel()
      .attributeGroups()
      .should.eql([
        'code: code.file.path=app/services/payment_service.rb, code.function.name=PaymentService#charge, code.line.number=18',
        'benchdog.flag: benchdog.flag.new-checkout=two-step',
      ])
  })

  test('with no span param, the panel shows the root span', async function () {
    await visit(`/traces/${DEMO_TRACE_ID}`)
    await view().panel().name().should.equal('click [data-test-place-order]')
  })

  // WI-9: the flame graph (FR-2, FR-6, NFR-3).
  test('the flame graph: 7 rows and 15 bars (FR-2)', async function (assert) {
    await visit(`/traces/${DEMO_TRACE_ID}?view=flame`)
    await view().viewName().should.equal('Flame graph')
    const flame = view().flame()
    await flame.rowCount().should.equal(7)
    await flame.bars().should.have.length(15)
    await flame.bars().should.include('4 PaymentService.charge 135-860')
    await flame.axis().should.equal('0 ms – 1.05 s')
    await auditA11y(assert)
  })

  test('a double click zooms to a span, and the URL keeps the zoom; Escape resets (FR-2)', async function (assert) {
    await visit(`/traces/${DEMO_TRACE_ID}?view=flame`)
    await view().flame().zoomTo('PaymentService.charge')
    await view().flame().axis().should.equal('135 ms – 860 ms')
    assert.ok(currentURL().includes('from=135') && currentURL().includes('to=860'), currentURL())
    await view().flame().press('Escape')
    await view().flame().axis().should.equal('0 ms – 1.05 s')
  })

  test('a click selects a span and opens the span panel (FR-2)', async function (assert) {
    await visit(`/traces/${DEMO_TRACE_ID}?view=flame`)
    await view().flame().click('PaymentService.charge')
    await view().panel().name().should.equal('PaymentService.charge')
    assert.ok(currentURL().includes(`span=${CHARGE}`), currentURL())
  })

  test('find a span: service:shop-recs keeps 3 bars, and the others dim (FR-6)', async function () {
    await visit(`/traces/${DEMO_TRACE_ID}?view=flame`)
    await view().find('service:shop-recs')
    await view().matchCount().should.equal('3 of 15 spans')
    await view().flame().undimmed().should.eql(['GET /recs', 'redis GET', 'SELECT similar_items'])
    await view().find('status:error duration:>700ms')
    await view()
      .flame()
      .undimmed()
      .should.eql(['POST /orders', 'POST /orders', 'PaymentService.charge'])
  })

  test('errors only dims the spans that are not errors and not their ancestors (FR-6)', async function () {
    await visit(`/traces/${DEMO_TRACE_ID}?view=flame`)
    await view().errorsOnly()
    await view()
      .flame()
      .undimmed()
      .should.eql([
        'click [data-test-place-order]',
        'POST /orders',
        'POST /orders',
        'PaymentService.charge',
        'POST /v1/payment_intents',
      ])
  })

  test('the keys move through the tree, and each bar has a name (FR-6, NFR-3)', async function () {
    await visit(`/traces/${DEMO_TRACE_ID}?view=flame`)
    const flame = view().flame()
    await flame.focus('POST /orders', 'shop-api')
    await flame.press('ArrowDown')
    await flame.focused().should.equal('SELECT products, shop-api, 9 ms')
    await flame.press('ArrowRight')
    await flame.focused().should.equal('GET /recs, shop-api, 78 ms')
    await flame.press('ArrowUp')
    await flame.focused().should.equal('POST /orders, shop-api, 845 ms, error')
    await flame.press('Enter')
    await view().panel().name().should.equal('POST /orders')
  })

  // WI-10: the waterfall and the span list (FR-3, FR-4).
  test('the waterfall: tree order, a time axis and the critical path (FR-3)', async function (assert) {
    await visit(`/traces/${DEMO_TRACE_ID}?view=waterfall`)
    await view().waterfall().axis().should.equal('0 ms – 1.05 s')
    await view()
      .waterfall()
      .names()
      .should.eql([
        'click [data-test-place-order]',
        'POST /orders',
        'POST /orders',
        'SELECT products',
        'GET /recs',
        'GET /recs',
        'redis GET',
        'SELECT similar_items',
        'PaymentService.charge',
        'POST /v1/payment_intents',
        'INSERT audit_log',
        'PaymentFailedJob send',
        'PaymentFailedJob process',
        'POST /email',
        'POST /email',
      ])
    await view().criticalPath()
    await view()
      .waterfall()
      .critical()
      .should.eql([
        'click [data-test-place-order]',
        'POST /orders',
        'POST /orders',
        'PaymentService.charge',
        'POST /v1/payment_intents',
      ])
    await auditA11y(assert)
  })

  test('the waterfall: collapse a span, collapse all and expand all (FR-3)', async function () {
    await visit(`/traces/${DEMO_TRACE_ID}?view=waterfall`)
    await view().waterfall().toggle('GET /recs')
    await view().waterfall().names().should.have.length(12)
    await view().waterfall().hiddenCounts().should.eql(['3 hidden'])
    await view().waterfall().collapseAll()
    await view().waterfall().names().should.eql(['click [data-test-place-order]'])
    await view().waterfall().expandAll()
    await view().waterfall().names().should.have.length(15)
  })

  test('the span list: one row for each service and name, most exec time first (FR-4)', async function (assert) {
    await visit(`/traces/${DEMO_TRACE_ID}?view=list`)
    const rows = await view().spanList().rowTexts()
    assert.strictEqual(rows[0], 'api.stripe.com POST /v1/payment_intents 1 1 690 ms 690 ms 63%')
    assert.true(rows.includes('shop-worker POST /email 1 70 ms 10 ms 1%'), rows.join(' | '))
    assert.true(rows.includes('shop-notify POST /email 1 60 ms 60 ms 6%'), rows.join(' | '))
    await view().spanList().clickRow('api.stripe.com POST /v1/payment_intents')
    await view().panel().name().should.equal('POST /v1/payment_intents')
    await auditA11y(assert)
  })
})
