import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { currentURL, visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import {
  DEMO_TRACE_ID,
  demoTraceLogs,
  demoTraceOtlp,
  demoTraceSpans,
} from 'benchdog-dashboard/demo-trace'
import { auditA11y, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { DashboardPageHarness } from '../harnesses/observe.ts'
import { ListInspectorHarness } from '../harnesses/inspector.ts'
import { CodePageHarness, LogsPageHarness, TracesListHarness } from '../harnesses/trace.ts'

const page = () => new DashboardPageHarness(ember())
const inspector = () => new ListInspectorHarness()
const traces = () => new TracesListHarness(ember())
const code = () => new CodePageHarness(ember())
const logs = () => new LogsPageHarness(ember())

const FILE = 'app/services/payment_service.rb'

/** The checkout trace of the demo (15 spans in 5 services, with errors), with its logs. */
function seedTrace(backend: Backend) {
  const start = Date.now() - 60_000
  const otlp = demoTraceOtlp(
    demoTraceSpans(DEMO_TRACE_ID, start),
    demoTraceLogs(DEMO_TRACE_ID, start),
    'development',
  )
  backend.observe.ingestTraces(otlp.traces)
  backend.observe.ingestLogs(otlp.logs)
}

/** One rule and one channel with the same id, `ops`. */
async function seedAlerts(backend: Backend) {
  const audit = { actor: { id: 'test' }, source: 'dashboard' as const, reason: 'Test' }
  await backend.observeConfig.write(
    'development',
    {
      kind: 'alertChannel',
      channel: {
        id: 'ops',
        name: 'Ops hook',
        kind: 'webhook',
        target: 'https://hooks.example/ops',
      },
    },
    audit,
  )
  await backend.observeConfig.write(
    'development',
    {
      kind: 'alertRule',
      rule: {
        id: 'ops',
        name: 'Checkout errors',
        conditions: [{ kind: 'errors', threshold: 10 }],
        windowMinutes: 15,
        channels: ['ops'],
        enabled: true,
      },
    },
    audit,
  )
}

// The console workspace PRD (2026-12-07), WI-5: Traces, Code, Logs and Alerts in the inspector.
module('Acceptance | console workspace: observe pages', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('Traces: a click on a trace shows it in the inspector, with its time by service', async function (assert) {
    seedTrace(backend())
    await visit('/traces')
    await inspector().isOpen().should.be.false()

    await traces().select('click [data-test-place-order]')
    await inspector().label().should.equal('Trace')
    await inspector().title().should.equal('click [data-test-place-order]')
    assert.strictEqual(currentURL(), `/traces?sel=${DEMO_TRACE_ID}`)
    await inspector().textOf('trace-root-service').should.equal('shop-web')
    await inspector().textOf('trace-sub').should.equal('1050.0 ms · 15 spans · 5 services')
    await inspector().textOf('trace-errors').should.equal('4')
    await inspector()
      .textOf('trace-services')
      .should.equal(
        'shop-api 2358 ms shop-web 1820 ms shop-worker 220 ms shop-recs 127 ms shop-notify 60 ms',
      )
    await auditA11y(assert)

    await inspector().clickInPane('Open the trace page')
    assert.strictEqual(currentURL(), `/traces/${DEMO_TRACE_ID}`)
  })

  test('Traces: ?sel= on load opens the inspector, and Esc closes it', async function (assert) {
    seedTrace(backend())
    await visit(`/traces?sel=${DEMO_TRACE_ID}`)
    await inspector().title().should.equal('click [data-test-place-order]')
    await inspector().press('Escape')
    await inspector().isOpen().should.be.false()
    assert.strictEqual(currentURL(), '/traces')
  })

  test('Code: a click on a file shows it in the inspector, and the open link shows its lines', async function (assert) {
    seedTrace(backend())
    await visit('/code')
    await code().selectFile(FILE)
    await inspector().label().should.equal('File')
    await inspector().title().should.equal(FILE)
    assert.strictEqual(currentURL(), `/code?sel=${encodeURIComponent(`shop-api/${FILE}`)}`)
    await inspector().textOf('file-service').should.equal('shop-api')
    await auditA11y(assert)

    await inspector().clickInPane('Open the file')
    assert.strictEqual(currentURL(), `/code?file=${encodeURIComponent(FILE)}`)
    await inspector().isOpen().should.be.false()
    await code().lines().should.have.length(3)
  })

  test('Code: a click on a line shows its detail in the inspector, and ?line= opens it', async function (assert) {
    seedTrace(backend())
    await visit(`/code?file=${FILE}`)
    await code().selectLine(27)
    await inspector().label().should.equal('Line')
    await inspector().title().should.equal('Line 27 PaymentService#charge')
    assert.strictEqual(currentURL(), `/code?file=${encodeURIComponent(FILE)}&line=27`)
    await code().context().should.eql(['24', '25', '26', '27 hit', '28'])
    await auditA11y(assert)

    await inspector().press('Escape')
    assert.strictEqual(currentURL(), `/code?file=${encodeURIComponent(FILE)}`)
    await visit(`/code?file=${FILE}&line=18`)
    await inspector().title().should.equal('Line 18 PaymentService#charge')
  })

  test('Logs: a click on a log shows it in the inspector, and the URL keeps it', async function (assert) {
    seedTrace(backend())
    await visit('/logs')
    await logs().open('Card declined for order 10481')
    await inspector().label().should.equal('Log record')
    await inspector().title().should.equal('Card declined for order 10481')
    assert.true(currentURL().startsWith('/logs?sel='), currentURL())
    const selected = currentURL()

    await inspector().press('Escape')
    assert.strictEqual(currentURL(), '/logs')
    await visit(selected)
    await inspector().title().should.equal('Card declined for order 10481')
    await logs()
      .writtenBy()
      .should.equal('Written by PaymentService#charge app/services/payment_service.rb:26')
  })

  test('Alerts: a click on a rule or a channel shows it in the inspector', async function (assert) {
    await seedAlerts(backend())
    await visit('/alerts')
    await page().follow('Checkout errors')
    await inspector().label().should.equal('Alert rule')
    await inspector().title().should.equal('Checkout errors')
    assert.strictEqual(currentURL(), '/alerts?sel=rule%3Aops')
    await inspector().textOf('rule-when').should.equal('errors > 10')
    await inspector().textOf('rule-channels').should.equal('ops')
    await auditA11y(assert)

    await page().follow('Ops hook')
    await inspector().label().should.equal('Alert channel')
    await inspector().title().should.equal('Ops hook')
    assert.strictEqual(currentURL(), '/alerts?sel=channel%3Aops')
    await inspector().textOf('channel-target').should.equal('https://hooks.example/ops')

    await visit('/alerts?sel=rule%3Aops')
    await inspector().title().should.equal('Checkout errors')
  })

  test('Alerts, FR-6: New rule and New channel show their form in the inspector beside the list', async function (assert) {
    await seedAlerts(backend())
    await visit('/alerts')
    await page().follow('New rule')
    assert.strictEqual(currentURL(), '/alerts/rules/new')
    await inspector().title().should.equal('New alert rule')
    await inspector().listShows().should.be.true()
    await page().tableRows('Rules').should.have.length(1)
    await auditA11y(assert)
    await inspector().press('Escape')
    assert.strictEqual(currentURL(), '/alerts')

    await page().follow('New channel')
    assert.strictEqual(currentURL(), '/alerts/channels/new')
    await inspector().title().should.equal('New alert channel')
    await page().tableRows('Channels').should.have.length(1)
    await auditA11y(assert)
  })
})
