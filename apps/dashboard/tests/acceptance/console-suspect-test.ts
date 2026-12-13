import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { currentURL, select, visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import type ApiService from 'benchdog-dashboard/services/api'
import type SessionService from 'benchdog-dashboard/services/session'

import { auditA11y, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { DashboardPageHarness } from '../harnesses/observe.ts'
import { ListInspectorHarness } from '../harnesses/inspector.ts'

const page = () => new DashboardPageHarness(ember())
const inspector = () => new ListInspectorHarness()

const NEW = 'a'.repeat(64)
const OLD = 'b'.repeat(64)

/** One error event of an issue in `env`, at `ms`. */
function error(backend: Backend, env: string, fingerprint: string, message: string, ms: number) {
  const attribute = (key: string, value: string) => ({ key, value: { stringValue: value } })
  backend.observe.ingestLogs({
    resourceLogs: [
      {
        resource: {
          attributes: [
            attribute('deployment.environment.name', env),
            attribute('service.name', 'shop-web'),
            attribute('service.version', '1.2'),
          ],
        },
        scopeLogs: [
          {
            logRecords: [
              {
                timeUnixNano: `${BigInt(ms) * 1_000_000n}`,
                severityText: 'ERROR',
                severityNumber: 17,
                attributes: [
                  attribute('exception.type', 'RangeError'),
                  attribute('exception.message', message),
                  attribute('benchdog.fingerprint', fingerprint),
                ],
              },
            ],
          },
        ],
      },
    ],
  })
}

/**
 * A change of `new-checkout` in `env` now, an issue first seen after it, and an issue first seen
 * two hours before it.
 */
async function suspectData(backend: Backend, env: string) {
  await backend.seed(env, { key: 'new-checkout', gates: { percentageOfActors: 25 } })
  error(backend, env, NEW, 'Invalid currency code: undefined', Date.now())
  error(backend, env, OLD, 'Loading chunk 417 failed.', Date.now() - 2 * 3_600_000)
}

/** Counts the requests to the audit log from now on. */
function countAudit(owner: { lookup(name: string): unknown }) {
  const api = owner.lookup('service:api') as ApiService
  const send = api.fetch
  const count = { audit: 0 }
  api.fetch = (url, init) => {
    if (new URL(url).pathname.endsWith('/audit')) count.audit++
    return send(url, init)
  }
  return count
}

/** Makes each request whose path ends with `suffix` fail with a 500. */
function failRequests(owner: { lookup(name: string): unknown }, suffix: string) {
  const api = owner.lookup('service:api') as ApiService
  const send = api.fetch
  api.fetch = (url, init) =>
    new URL(url).pathname.endsWith(suffix)
      ? Promise.resolve(new Response(null, { status: 500 }))
      : send(url, init)
}

const UNKNOWN = 'The audit log could not be read.'

// The console workspace PRD (2026-12-07), WI-7: suspect change (FR-7) and approval health (FR-8).
module('Acceptance | console suspect change', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('Issues: the list and the inspector show the flag change before the first event', async function (assert) {
    await suspectData(backend(), 'development')
    const count = countAudit(this.owner)
    await visit('/issues')
    assert.strictEqual(count.audit, 1, 'the page asks for the audit log one time')
    await page().textOf('suspect-cell').should.equal('new-checkout')
    await page().textOf('no-suspect').should.equal('None found')

    await visit(`/issues?sel=${NEW}`)
    await inspector().textOf('suspect-change').should.contain('Suspect change')
    await inspector().textOf('suspect-change').should.contain('new-checkout created: 25% of actors')
    await inspector()
      .textOf('suspect-change')
      .should.contain('in the 60 minutes before the first event')
    await inspector().headerControls().should.contain('Turn off new-checkout')
    assert.strictEqual(count.audit, 1, 'a selection sends no request for the audit log (NFR-3)')
    await auditA11y(assert)

    await inspector().clickInPane('Open the flag')
    assert.strictEqual(currentURL(), '/flags/new-checkout')

    await visit(`/issues?sel=${OLD}`)
    await inspector().textOf('suspect-change').should.equal('')
    await inspector().headerControls().should.not.contain('Turn off new-checkout')
  })

  test('Issues: Turn off is the kill switch, with a reason, where the environment is not protected', async function (assert) {
    await suspectData(backend(), 'development')
    await visit(`/issues?sel=${NEW}`)
    await inspector().clickInPane('Turn off new-checkout')
    await page().submit('Turn off the flag')
    await page().fieldErrors().should.eql(['Say why. It goes in the audit log.'])
    await page().fill('Reason', 'Card errors after the ramp')
    await page().submit('Turn off the flag')
    await inspector().textOf('turn-off-done').should.equal('new-checkout is off in development.')
    const flag = (await backend().store.load('development')).flags['new-checkout']
    assert.false(flag?.enabled, 'the flag is off')
  })

  test('Issues: Turn off starts again on another issue', async function () {
    await suspectData(backend(), 'development')
    error(backend(), 'development', 'c'.repeat(64), 'Bad total', Date.now())
    await visit(`/issues?sel=${NEW}`)
    await inspector().clickInPane('Turn off new-checkout')
    await page().fill('Reason', 'Card errors after the ramp')
    await visit(`/issues?sel=${'c'.repeat(64)}`)
    await inspector().title().should.equal('RangeError Bad total')
    await inspector().headerControls().should.contain('Turn off new-checkout')
    await page().hasText('turn-off-form').should.be.false()
  })

  test('Issues: Turn off is a change request in Approvals where the environment is protected', async function (assert) {
    await suspectData(backend(), 'regulated')
    await visit('/')
    await select('[data-test-environment]', 'regulated')
    await visit(`/issues?sel=${NEW}`)
    await inspector().clickInPane('Turn off new-checkout')
    await page().fill('Reason', 'Card errors after the ramp')
    await page().submit('Ask to turn off the flag')
    await inspector()
      .textOf('turn-off-done')
      .should.equal('regulated is protected. The change waits in Approvals.')
    const [approval] = await backend().approvals.list('regulated', 'pending')
    assert.deepEqual(approval?.change, {
      kind: 'putFlag',
      flag: { key: 'new-checkout', gates: { percentageOfActors: 25 }, enabled: false },
    })
    assert.notStrictEqual(
      (await backend().store.load('regulated')).flags['new-checkout']?.enabled,
      false,
      'the flag stays on until a second person approves',
    )
    await inspector().clickInPane('Open in Approvals')
    assert.strictEqual(currentURL(), `/approvals?sel=${approval?.id}`)
  })

  test('Flags: the inspector shows the issues first seen after the last change', async function (assert) {
    await suspectData(backend(), 'development')
    await visit('/?sel=new-checkout')
    await inspector().textOf('related-issues').should.contain('Related in Observe')
    await inspector().textOf('related-issues').should.contain('Invalid currency code: undefined')
    await inspector()
      .textOf('related-issues')
      .should.contain('First seen 0 min after the last change')
    await inspector().textOf('related-issues').should.not.contain('Loading chunk 417 failed.')
    await auditA11y(assert)
    await inspector().clickInPane('RangeError Invalid currency code: undefined')
    assert.strictEqual(currentURL(), `/issues?sel=${NEW}`)
  })

  test('Approvals: a pending flag change shows its suspect issues before Approve', async function (assert) {
    await suspectData(backend(), 'regulated')
    await backend().approvals.create({
      id: 'approval-1',
      environment: 'regulated',
      state: 'pending',
      requestedBy: 'eve',
      requestedAt: new Date().toISOString(),
      reason: 'Go to 100%',
      decidedBy: null,
      change: { kind: 'putFlag', flag: { key: 'new-checkout', gates: { boolean: true } } },
    })
    await visit('/')
    await select('[data-test-environment]', 'regulated')
    backend().user = { id: 'amy' }
    await (this.owner.lookup('service:session') as SessionService).load()
    await visit('/approvals?sel=approval-1')
    await inspector()
      .textOf('approval-health')
      .should.contain('New issue after the last change of new-checkout')
    await inspector().textOf('approval-health').should.contain('Invalid currency code: undefined')
    await inspector().textOf('approval-health').should.not.contain('Loading chunk 417 failed.')
    const health = document.querySelector('[data-test-approval-health]')
    const approve = document.querySelector('[data-test-approve]')
    assert.true(
      Boolean(
        health &&
        approve &&
        health.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
      'the health box comes before Approve',
    )
    await auditA11y(assert)
  })

  test('Issues: with no audit log, the column and the card say "Not known", and Turn off does not show', async function (assert) {
    await suspectData(backend(), 'development')
    failRequests(this.owner, '/audit')
    await visit(`/issues?sel=${NEW}`)
    await page().textOf('no-suspect').should.equal('')
    assert.dom('[data-test-suspect-unknown]').exists({ count: 2 }, 'each row says it')
    assert.dom('[data-test-suspect-unknown]').hasText('Not known')
    assert.dom('[data-test-suspect-unknown]').hasAttribute('title', UNKNOWN)
    await inspector().textOf('suspect-change-unknown').should.contain('Not known')
    assert.dom('[data-test-suspect-change-unknown] [title]').hasAttribute('title', UNKNOWN)
    await inspector().headerControls().should.not.contain('Turn off new-checkout')
  })

  test('Flags: with no issues, "Related in Observe" says "Not known"', async function (assert) {
    await suspectData(backend(), 'development')
    failRequests(this.owner, '/observe/issues')
    await visit('/?sel=new-checkout')
    await inspector().textOf('related-issues').should.equal('')
    await inspector().textOf('related-unknown').should.contain('Not known')
    assert
      .dom('[data-test-related-unknown] [title]')
      .hasAttribute('title', 'The issues or the audit log could not be read.')
  })

  test('Approvals: with no audit log, the health box says "Not known"', async function (assert) {
    await suspectData(backend(), 'regulated')
    await backend().approvals.create({
      id: 'approval-1',
      environment: 'regulated',
      state: 'pending',
      requestedBy: 'eve',
      requestedAt: new Date().toISOString(),
      reason: 'Go to 100%',
      decidedBy: null,
      change: { kind: 'putFlag', flag: { key: 'new-checkout', gates: { boolean: true } } },
    })
    await visit('/')
    await select('[data-test-environment]', 'regulated')
    backend().user = { id: 'amy' }
    await (this.owner.lookup('service:session') as SessionService).load()
    failRequests(this.owner, '/audit')
    await visit('/approvals?sel=approval-1')
    await inspector().textOf('approval-health').should.equal('')
    await inspector().textOf('approval-health-unknown').should.contain('Not known')
    assert
      .dom('[data-test-approval-health-unknown] [title]')
      .hasAttribute('title', 'The issues or the audit log could not be read.')
  })
})
