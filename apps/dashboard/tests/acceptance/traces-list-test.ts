import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { currentURL, visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import { DEMO_TRACE_ID, demoTraceOtlp, demoTraceSpans } from 'benchdog-dashboard/demo-trace'
import { auditA11y, setupBackend } from '../helpers.ts'
import { TracesListHarness } from '../harnesses/trace.ts'

const list = () => new TracesListHarness(ember())
const RECS_TRACE = '9c1e4a7b2d5f8a0c3e6b9d2f5a8c1e4b'

// Phase 31d, WI-14: the traces list with one search field, facets and a histogram (FR-10).
module('Acceptance | traces list', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  hooks.beforeEach(function () {
    // The checkout trace of the demo: 15 spans in 5 services, release 1.2, with errors, 1050 ms.
    const checkout = demoTraceOtlp(
      demoTraceSpans(DEMO_TRACE_ID, Date.now() - 60_000),
      [],
      'development',
    )
    backend().observe.ingestTraces(checkout.traces)
    // A fast trace of one service in release 1.1, with no error.
    const recs = demoTraceOtlp(
      [
        {
          timestamp: new Date(Date.now() - 30_000).toISOString(),
          traceId: RECS_TRACE,
          spanId: '00000000000000b1',
          parentSpanId: '',
          name: 'GET /recs',
          kind: 'Server',
          serviceName: 'shop-recs',
          durationNs: 64_000_000,
          statusCode: 'Unset',
          statusMessage: '',
          attributes: {},
          resource: { 'service.name': 'shop-recs', 'service.version': '1.1' },
        },
      ],
      [],
      'development',
    )
    backend().observe.ingestTraces(recs.traces)
  })

  test('the grid, the facets with counts and the histogram with p50, p95 and p99 (FR-10)', async function (assert) {
    await visit('/traces')
    await list()
      .rows()
      .should.eql([
        '<time> shop-recs GET /recs 64.0 ms 1 1',
        '<time> shop-web click [data-test-place-order] error 1050.0 ms 15 5',
      ])
    await list()
      .timeBar('click [data-test-place-order]')
      .should.equal(
        'Time by service: shop-api 51%, shop-web 40%, shop-worker 5%, shop-recs 3%, shop-notify 1%',
      )
    await list()
      .facets()
      .should.eql([
        'Service shop-recs 2',
        'Service shop-api 1',
        'Service shop-notify 1',
        'Service shop-web 1',
        'Service shop-worker 1',
        'Status Error 1',
        'Status Ok 1',
        'Release 1.1 1',
        'Release 1.2 1',
      ])
    await list().histogram().should.equal('2 traces · p50 64 ms · p95 1.05 s · p99 1.05 s')
    await list().range().should.equal('24 h')
    await auditA11y(assert)
  })

  test('a facet filters the grid, the histogram and the other facets (FR-10)', async function (assert) {
    await visit('/traces')
    await list().checkFacet('Status', 'Error')
    await list().searchText().should.equal('status:error')
    await list()
      .rows()
      .should.eql(['<time> shop-web click [data-test-place-order] error 1050.0 ms 15 5'])
    await list().histogram().should.equal('1 trace · p50 1.05 s · p95 1.05 s · p99 1.05 s')
    await list()
      .facets()
      .should.eql([
        'Service shop-api 1',
        'Service shop-notify 1',
        'Service shop-recs 1',
        'Service shop-web 1',
        'Service shop-worker 1',
        'Status Error 1 checked',
        'Release 1.2 1',
      ])
    await list().checkFacet('Status', 'Error')
    await list().searchText().should.equal('')
    await list().rows().should.have.length(2)
    await auditA11y(assert)
  })

  test('a drag on the histogram sets the duration filter (FR-10)', async function () {
    await visit('/traces')
    await list().drag(0.5, 1)
    await list().searchText().should.equal('duration:750ms..1.5s')
    await list()
      .rows()
      .should.eql(['<time> shop-web click [data-test-place-order] error 1050.0 ms 15 5'])
  })

  test('the search field takes service:, release:, duration: and text; the range buttons (FR-10)', async function (assert) {
    await visit('/traces')
    await list().search('service:shop-recs release:1.1')
    await list().rows().should.eql(['<time> shop-recs GET /recs 64.0 ms 1 1'])
    await list().search('duration:>500ms')
    await list()
      .rows()
      .should.eql(['<time> shop-web click [data-test-place-order] error 1050.0 ms 15 5'])
    await list().search('duration:fast')
    await list()
      .fieldErrors()
      .should.eql(['Type a duration such as duration:>500ms or duration:1s..2.5s.'])
    await list().search('')
    await list().setRange('1 h')
    assert.true(currentURL().includes('range=1h'), currentURL())
    await list().range().should.equal('1 h')
    await list().rows().should.have.length(2)
  })

  test('"Related traces" of a span opens the list with its service and name (FR-10)', async function () {
    await visit(`/traces/${DEMO_TRACE_ID}`)
    await list().followRelated()
    await list().searchText().should.equal('service:shop-web click [data-test-place-order]')
    await list()
      .rows()
      .should.eql(['<time> shop-web click [data-test-place-order] error 1050.0 ms 15 5'])
  })
})
