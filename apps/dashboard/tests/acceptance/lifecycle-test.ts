import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { click, currentURL, fillIn, findAll, select, visit } from '@ember/test-helpers'

import type SessionService from 'benchdog-dashboard/services/session'

import { auditA11y, field, setupBackend } from '../helpers.ts'

const DAY = 86_400_000

module('Acceptance | lifecycle', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('a change in a protected environment waits for an approver', async function (assert) {
    backend().user = { id: 'eve' }
    await backend().seed('regulated', { key: 'a' })
    await visit('/')
    await select('[data-test-environment]', 'regulated')
    await click('[data-test-flag="a"] a')
    await click(field('everyone', '[role="switch"]'))
    await fillIn(field('reason'), 'Open it up')
    await click('[data-test-fw-submit]')
    assert.dom('[data-test-notice]').includesText('approval')
    assert.deepEqual((await backend().store.load('regulated')).flags.a, { key: 'a' })

    // A new sign-in: the session loads the user again.
    backend().user = { id: 'amy' }
    await (this.owner.lookup('service:session') as SessionService).load()
    await visit('/approvals')
    assert.dom('[data-test-approval]').exists({ count: 1 })
    assert.dom('[data-test-approval]').includesText('eve')
    assert.dom('[data-test-approval]').includesText('Open it up')
    await auditA11y(assert)
    await fillIn('[data-test-decision-reason]', 'Fine by me')
    await click('[data-test-approve]')
    assert.dom('[data-test-approval]').doesNotExist()
    assert.deepEqual((await backend().store.load('regulated')).flags.a, {
      key: 'a',
      gates: { boolean: true },
    })
  })

  test('the requester cannot approve their own change', async function (assert) {
    backend().user = { id: 'eve' }
    await backend().seed('regulated', { key: 'a' })
    await visit('/')
    await select('[data-test-environment]', 'regulated')
    await click('[data-test-flag="a"] a')
    await fillIn(field('reason'), 'mine')
    await click('[data-test-fw-submit]')
    await visit('/approvals')
    assert.dom('[data-test-approve]').doesNotExist()
    assert.dom('[data-test-approval-own]').hasText('You cannot approve your own change.')
  })

  test('the flag list shows the last use and marks stale flags', async function (assert) {
    await backend().seed('development', { key: 'fresh', gates: { percentageOfActors: 50 } })
    await backend().seed('development', { key: 'old', gates: { percentageOfActors: 50 } })
    await backend().usage.record('development', [
      {
        flag: 'fresh',
        lastEvaluatedAt: new Date(Date.now() - DAY).toISOString(),
        lastVariation: 'on',
        count: 3,
      },
      {
        flag: 'old',
        lastEvaluatedAt: new Date(Date.now() - 90 * DAY).toISOString(),
        lastVariation: 'off',
        count: 1,
      },
    ])
    await visit('/')
    assert.dom('[data-test-flag="old"] [data-test-stale]').exists()
    assert
      .dom('[data-test-flag="old"] [data-test-stale]')
      .hasAttribute('title', 'Not evaluated for 30 days')
    assert.dom('[data-test-flag="fresh"] [data-test-stale]').doesNotExist()
    assert.ok(
      findAll('[data-test-flag="fresh"] [data-test-last-used]')[0]!.textContent!.includes(
        '1 day ago',
      ),
    )
    assert.strictEqual(currentURL(), '/')
  })
})
