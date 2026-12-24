import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { currentURL, visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import {
  DEMO_TRACE_ID,
  PAYMENT_DECLINED_ISSUE,
  demoTraceLogs,
  demoTraceOtlp,
  demoTraceSpans,
} from 'benchdog-dashboard/demo-trace'
import { auditA11y, setupBackend } from '../helpers.ts'
import { CodePageHarness } from '../harnesses/trace.ts'

const page = () => new CodePageHarness(ember())
const FILE = 'app/services/payment_service.rb'

// Phase 31d, WI-13: the Code page, from code to telemetry (FR-18, FR-19).
module('Acceptance | code page', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  hooks.beforeEach(function () {
    const start = Date.now() - 60_000
    const otlp = demoTraceOtlp(
      demoTraceSpans(DEMO_TRACE_ID, start),
      demoTraceLogs(DEMO_TRACE_ID, start),
      'development',
    )
    backend().observe.ingestTraces(otlp.traces)
    backend().observe.ingestLogs(otlp.logs)
  })

  test('the files with telemetry, the most errors first (FR-18)', async function (assert) {
    await visit('/code')
    await page().heading().should.equal('Code')
    const files = await page().files()
    assert.strictEqual(files[0], `${FILE} shop-api 1 1 1`, files.join(' | '))
    await page().command().should.equal('benchdog code <file>[:<line>]')
    await auditA11y(assert)
  })

  test('the lines of a file, and the selected line with its issue, trace and code (FR-18)', async function (assert) {
    await visit('/code')
    await page().openFile(FILE)
    assert.strictEqual(currentURL(), `/code?file=${encodeURIComponent(FILE)}`)
    await page()
      .lines()
      .should.eql([
        '18 PaymentService#charge 1 725 ms 0',
        '26 PaymentService#charge 0 0 WARN 1',
        '27 PaymentService#charge 0 1',
      ])
    await page().selectLine(27)
    await page().command().should.equal(`benchdog code ${FILE}:27`)
    await page().lineLinks().should.include(`Issue · 1 event|/issues/${PAYMENT_DECLINED_ISSUE}`)
    await page().context().should.eql(['24', '25', '26', '27 hit', '28'])
    await auditA11y(assert)
  })

  test('a file with no telemetry says so (FR-18)', async function () {
    await visit('/code?file=app/models/nothing.rb')
    await page()
      .empty()
      .should.equal(
        'No spans, errors or logs from this file in the last 7 days. Code origin needs SDK 0.7 or later.',
      )
  })

  test('the range buttons change the days (FR-18)', async function (assert) {
    await visit(`/code?file=${FILE}`)
    await page().setRange('14 days')
    assert.true(currentURL().includes('days=14'), currentURL())
    await page().lines().should.have.length(3)
  })
})
