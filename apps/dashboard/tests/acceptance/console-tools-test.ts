import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { visit, waitUntil } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'
import { MASK } from '@benchdog-ts/core'

import { auditA11y, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { LogsPageHarness } from '../harnesses/trace.ts'
import { TrustHarness } from '../harnesses/trust.ts'
import type LogsController from 'benchdog-dashboard/controllers/logs'

const tools = () => new TrustHarness()
const logs = () => new LogsPageHarness(ember())

const id = (value: string) => ({ Equal: [{ Property: 'flipper_id' }, value] })

/** One log record of the `shop-api` service in development, `ago` ms before now. */
function ingestLog(backend: Backend, body: string, ago = 0) {
  backend.observe.ingestLogs({
    resourceLogs: [
      {
        resource: {
          attributes: [
            { key: 'deployment.environment.name', value: { stringValue: 'development' } },
            { key: 'service.name', value: { stringValue: 'shop-api' } },
          ],
        },
        scopeLogs: [
          {
            logRecords: [
              {
                timeUnixNano: `${BigInt(Date.now() - ago) * 1_000_000n}`,
                severityText: 'WARN',
                body: { stringValue: body },
              },
            ],
          },
        ],
      },
    ],
  })
}

// The console workspace PRD (2026-12-07), WI-8: the tools of FR-9.
module('Acceptance | console workspace, the tools of FR-9', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('Segments: "Test an actor" checks the flags that use the segment', async function (assert) {
    await backend().seedSegment('development', 'partners', { Any: [id('org:2'), id('org:4')] })
    await backend().seed('development', {
      key: 'new-checkout',
      enabled: true,
      rules: [{ id: 'partners', expression: { Segment: 'partners' }, serve: { variation: 'on' } }],
    })
    await visit('/segments?sel=partners')
    await tools().fill('Actor id to test', 'org:2')
    await tools().click('Test')
    await tools()
      .rows('segment-test-result')
      .should.eql(['new-checkout On. The rule "partners" matches.'])
    await tools().fill('Actor id to test', 'org:9')
    await tools().click('Test')
    await tools().rows('segment-test-result').should.eql(['new-checkout Off. No gate matches.'])
    await auditA11y(assert)
  })

  test('Segments: a segment that no flag uses has nothing to test', async function () {
    await backend().seedSegment('development', 'big', { Equal: [{ Property: 'plan' }, 'pro'] })
    await visit('/segments?sel=big')
    await tools().textOf('segment-test').should.include('No flag uses this segment')
    await tools().canClick('Test').should.equal(false)
  })

  test('Privacy: "Test on a sample" applies the rule with the redaction code of core', async function (assert) {
    await backend().observeConfig.write(
      'development',
      {
        kind: 'rules',
        rules: {
          redact: [
            { id: 'cards', detect: ['card'], action: 'mask' },
            { id: 'secrets', keys: ['password'], action: 'drop' },
          ],
        },
      },
      { actor: { id: 'seed' }, source: 'code', reason: 'seed' },
    )
    await visit('/settings/privacy?sel=1')
    await tools().fill('Sample', 'payment failed for card 4242 4242 4242 4242')
    await tools().textOf('redact-sample-result').should.equal(`payment failed for card ${MASK}`)
    await auditA11y(assert)

    // A key rule matches a key, so its sample is a JSON object.
    await visit('/settings/privacy?sel=2')
    await tools().fill('Sample', '{"user": "ana", "password": "hunter2"}')
    await tools().textOf('redact-sample-result').should.equal('{"user":"ana"}')
  })

  test('Privacy: the sample shows the error of a bad pattern', async function () {
    await backend().observeConfig.write(
      'development',
      {
        kind: 'rules',
        rules: { redact: [{ id: 'orders', pattern: 'ORD-[0-9]{6}', action: 'mask' }] },
      },
      { actor: { id: 'seed' }, source: 'code', reason: 'seed' },
    )
    await visit('/settings/privacy?sel=1')
    await tools().fill('Sample', 'order ORD-123456 failed')
    await tools().textOf('redact-sample-result').should.equal(`order ${MASK} failed`)
    await tools().fill('Value of rule 1', 'ORD-[')
    await tools().textOf('redact-sample-error').should.include('Invalid regular expression')
  })

  test('Logs: Live tail puts new logs at the top, and Pause stops it', async function (assert) {
    ingestLog(backend(), 'first log', 60_000)
    await visit('/logs')
    ;(this.owner.lookup('controller:logs') as LogsController).tailMs = 20
    await logs().messages().should.eql(['first log'])

    await tools().click('Live tail')
    assert.dom('[data-test-live-tail]').hasAttribute('aria-pressed', 'true')
    ingestLog(backend(), 'second log')
    await waitUntil(() => document.body.textContent!.includes('second log'), { timeout: 3000 })
    await logs().messages().should.eql(['second log', 'first log'])

    await tools().click('Pause')
    ingestLog(backend(), 'third log')
    await new Promise(resolve => setTimeout(resolve, 200))
    await logs().messages().should.eql(['second log', 'first log'])

    await tools().click('Resume')
    await waitUntil(() => document.body.textContent!.includes('third log'), { timeout: 3000 })
    await logs().messages().should.eql(['third log', 'second log', 'first log'])
    await auditA11y(assert)
  })

  test('Logs: a selected record stays selected when new logs come in', async function () {
    ingestLog(backend(), 'first log', 60_000)
    await visit('/logs')
    ;(this.owner.lookup('controller:logs') as LogsController).tailMs = 20
    await logs().open('first log')
    await logs().detailTitle().should.equal('first log')
    await tools().click('Live tail')
    ingestLog(backend(), 'second log')
    await waitUntil(() => document.body.textContent!.includes('second log'), { timeout: 3000 })
    await logs().detailTitle().should.equal('first log')
  })

  test('Logs: the tail asks every 5 seconds by default', async function (assert) {
    await visit('/logs')
    assert.strictEqual((this.owner.lookup('controller:logs') as LogsController).tailMs, 5000)
  })
})
