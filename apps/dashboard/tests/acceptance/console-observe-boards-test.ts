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
import {
  AlertsPageHarness,
  CodePageHarness,
  LogsPageHarness,
  TraceViewHarness,
  TracesListHarness,
} from '../harnesses/trace.ts'

const page = () => new DashboardPageHarness(ember())
const inspector = () => new ListInspectorHarness()
const traces = () => new TracesListHarness(ember())
const view = () => new TraceViewHarness(ember())
const code = () => new CodePageHarness(ember())
const logs = () => new LogsPageHarness(ember())
const alerts = () => new AlertsPageHarness(ember())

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

/** Two rules (one off) and two channels. */
async function seedAlerts(backend: Backend) {
  const audit = { actor: { id: 'test' }, source: 'dashboard' as const, reason: 'Test' }
  const channels = [
    { id: 'ops', name: 'Ops hook', kind: 'webhook' as const, target: 'https://hooks.example/ops' },
    { id: 'team', name: '#team', kind: 'slack' as const, target: 'https://hooks.slack.example/t' },
  ]
  for (const channel of channels)
    await backend.observeConfig.write('development', { kind: 'alertChannel', channel }, audit)
  const rules = [
    {
      id: 'ops',
      name: 'Checkout errors',
      conditions: [{ kind: 'errors' as const, threshold: 10 }],
      windowMinutes: 15,
      channels: ['ops', 'team'],
      enabled: true,
    },
    {
      id: 'slow',
      name: 'Slow pages',
      conditions: [{ kind: 'vital' as const, name: 'LCP' as const, threshold: 2500 }],
      windowMinutes: 60,
      channels: ['ops'],
      enabled: false,
    },
  ]
  for (const rule of rules)
    await backend.observeConfig.write('development', { kind: 'alertRule', rule }, audit)
}

// The console workspace PRD (2026-12-07), WI-12: Traces, Code, Logs and Alerts to their boards.
module('Acceptance | console workspace: observe pages to the boards', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('Traces: the columns of the board, the "Errors only" chip and the facets in a menu', async function (assert) {
    seedTrace(backend())
    await visit('/traces')
    await traces()
      .columns()
      .should.eql(['start', 'service', 'trace', 'duration', 'spans', 'services', 'time'])
    await traces().facetsShown().should.be.false()
    await traces().errorsOnly().should.be.false()

    await traces().toggleErrorsOnly()
    assert.true(currentURL().includes('q=status%3Aerror'), currentURL())
    await traces().errorsOnly().should.be.true()
    await traces().searchText().should.equal('status:error')

    await traces().openFacets()
    await traces().facetsShown().should.be.true()
    await traces().facets().should.include('Status Error 1 checked')
    await auditA11y(assert)

    await traces().toggleErrorsOnly()
    await traces().searchText().should.equal('')
  })

  test('Traces: the inspector shows the status, the time of each service, and Open and Replay', async function (assert) {
    seedTrace(backend())
    await visit(`/traces?sel=${DEMO_TRACE_ID}`)
    await inspector().badge().should.equal('error')
    await inspector().textOf('trace-sub').should.equal('1.05 s · 15 spans · 5 services')
    await inspector()
      .textOf('trace-services')
      .should.match(
        /^shop-api [\d.]+ s shop-web [\d.]+ s shop-worker \d+ ms shop-recs \d+ ms shop-notify \d+ ms$/,
      )
    await inspector()
      .headerControls()
      .should.eql(['Open as a page', 'Close the inspector', 'Open the trace page', 'Replay'])
    await auditA11y(assert)

    await inspector().clickInPane('Replay')
    assert.true(currentURL().startsWith('/replays/replay-checkout'), currentURL())
  })

  test('Traces, Logs and Alerts: the key hints list only the keys that work', async function () {
    seedTrace(backend())
    await seedAlerts(backend())
    await visit('/traces')
    await page()
      .textOf('key-hints')
      .should.match(/^J K move\s+·\s+↵ open\s+·\s+Esc close inspector$/)
    await visit('/logs')
    await page()
      .textOf('key-hints')
      .should.match(/^J K move\s+·\s+Esc close inspector$/)
    await visit('/alerts')
    await page()
      .textOf('key-hints')
      .should.match(/^J K move\s+·\s+Esc close inspector$/)
  })

  test('Trace page: the waterfall opens first, and the flame graph is the second view', async function (assert) {
    seedTrace(backend())
    localStorage.removeItem('benchdog.trace.view')
    await visit(`/traces/${DEMO_TRACE_ID}`)
    await view().views().should.eql(['Waterfall', 'Flame graph', 'Span list'])
    await view().viewName().should.equal('Waterfall')
    await view().waterfall().names().should.include('PaymentService.charge')
    await auditA11y(assert)
  })

  test('Code: the Files and Lines toggle, and "Open in editor" in the file inspector', async function (assert) {
    seedTrace(backend())
    const settings = this.owner.lookup('service:code-settings') as { root: string }
    settings.root = '/src/shop'
    await visit('/code')
    await code().mode().should.equal('Files')
    await code().selectFile(FILE)
    await inspector().headerControls().should.include(`Open ${FILE} in VS Code`)
    await auditA11y(assert)

    await code().setMode('Lines')
    assert.strictEqual(currentURL(), `/code?file=${encodeURIComponent(FILE)}`)
    await code().mode().should.equal('Lines')
    await code().lines().should.have.length(3)

    await code().setMode('Files')
    assert.strictEqual(currentURL(), `/code?sel=${encodeURIComponent(`shop-api/${FILE}`)}`)
    await inspector().title().should.equal(FILE)
    settings.root = ''
  })

  test('Code: the issue of a line links from its inspector', async function () {
    seedTrace(backend())
    await visit(`/code?file=${FILE}&line=27`)
    await inspector()
      .textOf('line-issue')
      .should.match(/^Issue · /)
    // A line has no full page, so the header has no "Open as a page" icon.
    await inspector().headerControls().should.not.include('Open as a page')
  })

  test('Logs: the board columns, and the inspector with the JSON record, Copy and the links', async function (assert) {
    seedTrace(backend())
    await visit('/logs')
    await logs().columns().should.eql(['time', 'level', 'service', 'message', 'trace', 'code'])
    await logs().select('PaymentDeclined: card_declined')
    await inspector().badge().should.equal('ERROR')
    await inspector().headerControls().should.include('Copy the record')
    await logs().json().should.include('"severityText": "ERROR"')
    await logs()
      .linked()
      .should.eql([
        'Trace click [data-test-place-order]',
        'Code: app/services/payment_service.rb:27',
        'Issue: PaymentDeclined',
      ])
    await auditA11y(assert)

    await inspector().clickInPane('Show logs around this')
    assert.true(currentURL().includes(`q=trace%3A${DEMO_TRACE_ID}`), currentURL())
  })

  test('Alerts: counts on the headings, the Kind badges and the firing state', async function (assert) {
    await seedAlerts(backend())
    await visit('/alerts')
    await alerts().headings().should.eql(['Rules · 2', 'Channels · 2'])
    await alerts().column('Rules', 'firing').should.eql(['Quiet', 'Quiet'])
    await alerts().column('Rules', 'rule').should.eql(['Checkout errors', 'Slow pages off'])
    await alerts().column('Channels', 'kind').should.eql(['Webhook', 'Slack'])
    await alerts().column('Channels', 'channel').should.eql(['Ops hook', '#team'])
    await auditA11y(assert)
  })
})
