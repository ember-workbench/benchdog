import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import { auditA11y, setupBackend } from '../helpers.ts'
import { DashboardPageHarness } from '../harnesses/observe.ts'

const page = () => new DashboardPageHarness(ember())
const resource = {
  attributes: [
    { key: 'deployment.environment.name', value: { stringValue: 'development' } },
    { key: 'service.name', value: { stringValue: 'shop-api' } },
  ],
}
/** A time in the last hour, `n` ms after the start of it, as OTLP nanoseconds. */
// One base time for the whole file: two calls of Date.now() can be 1 ms apart, and then a span of
// 1200 ms shows as 1201 ms.
const BASE = Date.now() - 3_600_000
const at = (n: number) => `${BigInt(BASE + n) * 1_000_000n}`
const levels = ['INFO', 'WARN', 'ERROR'] as const

// Phase 31b: each dashboard grid is a Lattice grid (BENCHDOG_OBSERVE_PLAN.md, "Grids").
module('Acceptance | Lattice grids', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  // The API gives 100 logs at most.
  test('the logs grid puts only the rows in view in the DOM, and sorts by a column', async function (assert) {
    backend().observe.ingestLogs({
      resourceLogs: [
        {
          resource,
          scopeLogs: [
            {
              logRecords: Array.from({ length: 100 }, (_, n) => ({
                timeUnixNano: at(n * 1000),
                severityText: levels[n % 3],
                severityNumber: 9 + (n % 3) * 4,
                body: { stringValue: `Log ${String(n).padStart(3, '0')}` },
              })),
            },
          ],
        },
      ],
    })
    await visit('/logs')
    const grid = page().grid('Logs')
    await grid.rowCount().should.equal(100)
    await grid.renderedRowCount().should.be.below(100)
    // Newest first, as the API gives them.
    await grid.cell(0, 'message').text().should.equal('Log 099')
    await grid.sortBy('Message')
    await grid.header('Message').sort().should.equal('ascending')
    await grid.cell(0, 'message').text().should.equal('Log 000')
    await grid.sortBy('Message')
    await grid.header('Message').sort().should.equal('descending')
    await grid.cell(0, 'message').text().should.equal('Log 099')
    await grid.scrollToRow(99)
    await grid.cell(99, 'message').text().should.equal('Log 000')
    await auditA11y(assert)
  })

  test('the traces grid sorts by a number, not by its text', async function (assert) {
    const span = (trace: string, name: string, ms: number) => ({
      traceId: trace.repeat(32),
      spanId: `${trace.repeat(15)}1`,
      name,
      startTimeUnixNano: at(0),
      endTimeUnixNano: at(ms),
    })
    backend().observe.ingestTraces({
      resourceSpans: [
        {
          resource,
          scopeSpans: [
            {
              spans: [
                span('a', 'GET /slow', 1200),
                span('b', 'GET /fast', 90),
                span('c', 'GET /mid', 300),
              ],
            },
          ],
        },
      ],
    })
    await visit('/traces')
    const grid = page().grid('Traces')
    await grid.sortBy('Duration')
    await grid.column('trace').should.eql(['GET /fast', 'GET /mid', 'GET /slow'])
    await grid.sortBy('Duration')
    await grid.column('duration').should.eql(['1200.0 ms', '300.0 ms', '90.0 ms'])
    await page().follow('GET /mid')
    await page().heading().should.equal('GET /mid')
    await visit('/traces')
    await auditA11y(assert)
  })

  test('a column of a grid resizes with a drag or a key on its header', async function (assert) {
    backend().observe.ingestLogs({
      resourceLogs: [
        {
          resource,
          scopeLogs: [
            {
              logRecords: [
                { timeUnixNano: at(0), severityText: 'INFO', body: { stringValue: 'Hello' } },
              ],
            },
          ],
        },
      ],
    })
    await visit('/logs')
    const header = page().grid('Logs').header('Message')
    const start = await header.width()
    // The test container scales the app, so a drag of 60 screen px is more than 60 px of the grid.
    await header.resizeBy(60)
    await header.width().should.be.above(start)
    const dragged = await header.width()
    await header.resizeWithKey('ArrowLeft')
    await header.width().should.equal(dragged - 10)
    await auditA11y(assert)
  })

  test('the experiments grid links to each experiment', async function (assert) {
    await backend().observeConfig.write(
      'development',
      {
        kind: 'experiment',
        experiment: {
          key: 'checkout-button',
          flag: 'checkout_button',
          control: 'control',
          treatments: ['blue'],
          primary: {
            id: 'conversion',
            event: 'checkout.completed',
            aggregate: 'conversion',
            windowDays: 7,
            direction: 'increase',
          },
          guardrails: [],
          minimumEffect: 0.01,
          status: 'running',
        },
      },
      { actor: { id: 'alice' }, reason: 'Test the button', source: 'dashboard' },
    )
    await visit('/experiments')
    await page()
      .tableRows('Experiments')
      .should.eql(['checkout-button checkout_button conversion — Running'])
    await auditA11y(assert)
    await page().follow('checkout-button')
    await page().heading().should.equal('checkout-button')
  })
})
