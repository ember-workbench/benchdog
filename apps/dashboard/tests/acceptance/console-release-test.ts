import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { click, currentRouteName, currentURL, fillIn, select, visit } from '@ember/test-helpers'

import type SessionService from 'benchdog-dashboard/services/session'

import { auditA11y, field, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { ListInspectorHarness } from '../harnesses/inspector.ts'

const inspector = () => new ListInspectorHarness()

const id = (value: string) => ({ Equal: [{ Property: 'flipper_id' }, value] })
const PARTNERS = { Any: [id('org:2'), id('org:4')] }

/** A change by eve that waits for a second person in the regulated environment. */
async function pendingApproval(backend: Backend, n: number, key: string) {
  await backend.approvals.create({
    id: `approval-${n}`,
    environment: 'regulated',
    state: 'pending',
    requestedBy: 'eve',
    requestedAt: new Date(Date.now() + n).toISOString(),
    reason: `Change ${n}`,
    decidedBy: null,
    change: { kind: 'putFlag', flag: { key, gates: { boolean: true } } },
  })
}

// The console workspace PRD (2026-12-07), WI-2: the RELEASE pages in the inspector.
module('Acceptance | console release pages', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('Flags: a row shows its flag in the inspector, and the URL keeps it', async function (assert) {
    await backend().seed('development', {
      key: 'new-checkout',
      owner: 'Payments Team',
      tags: ['client'],
      gates: { percentageOfActors: 25 },
      rules: [{ id: 'beta', expression: { Segment: 'beta' }, serve: { variation: 'on' } }],
    })
    await backend().seed('development', { key: 'dark-mode', gates: { boolean: true } })
    await visit('/')
    await inspector().isOpen().should.be.false()

    await click('[data-test-select-flag="new-checkout"]')
    assert.strictEqual(currentURL(), '/?sel=new-checkout')
    await inspector().label().should.equal('Flag')
    await inspector().title().should.equal('new-checkout')
    await inspector().textOf('flag-type').should.equal('boolean')
    await inspector().textOf('flag-owner').should.equal('Payments Team')
    await inspector().textOf('flag-tags').should.equal('client')
    await inspector().textOf('flag-who').should.contain('25%')
    await inspector().textOf('flag-last-used').should.equal('never')
    await inspector().textOf('short-rules').should.contain('beta')
    assert.dom('[data-test-flag="new-checkout"]').exists('the list stays in view')
    await auditA11y(assert)
    await inspector().selectTab('Targeting')
    await inspector().textOf('targeting').should.contain('beta')

    await click('[data-test-flag="dark-mode"] [data-test-state]')
    await inspector().title().should.equal('dark-mode')
    assert.strictEqual(
      currentURL(),
      '/?sel=dark-mode&tab=targeting',
      'a click on the row selects it',
    )

    await visit('/?sel=new-checkout')
    await inspector().title().should.equal('new-checkout')
    await inspector().clickInPane('Open as a page')
    assert.strictEqual(currentURL(), '/flags/new-checkout')
  })

  test('Flags: Esc closes the inspector, and the key link still opens the flag page', async function (assert) {
    await backend().seed('development', { key: 'a' })
    await backend().seed('development', { key: 'b' })
    await visit('/?sel=a')
    await inspector().press('J')
    await inspector().title().should.equal('b')
    await inspector().press('Escape')
    assert.strictEqual(currentURL(), '/')
    await click('[data-test-flag="a"] a')
    assert.strictEqual(currentURL(), '/flags/a')
  })

  test('New flag: the form is in the inspector beside the list (FR-6)', async function (assert) {
    await backend().seed('development', { key: 'dark-mode' })
    await visit('/')
    await click('[data-test-new-flag]')
    assert.strictEqual(currentURL(), '/new')
    await inspector().title().should.equal('New flag')
    assert.dom('[data-test-flag="dark-mode"]').exists('the list stays in view')
    await auditA11y(assert)

    await inspector().press('Escape')
    assert.strictEqual(currentURL(), '/')

    await visit('/new')
    await fillIn(field('key'), 'new-checkout')
    await fillIn(field('reason'), 'Start the new checkout')
    await click('[data-test-fw-submit]')
    assert.strictEqual(currentRouteName(), 'flag')
  })

  test('Segments: the editor of a segment is in the inspector', async function (assert) {
    await backend().seedSegment('development', 'beta', { Equal: [{ Property: 'beta' }, true] })
    await backend().seedSegment('development', 'big', { Equal: [{ Property: 'plan' }, 'pro'] })
    await visit('/segments')
    await inspector().isOpen().should.be.false()

    await click('[data-test-segment-row="big"] [data-test-segment-summary]')
    assert.strictEqual(currentURL(), '/segments?sel=big')
    await inspector().label().should.equal('Segment')
    await inspector().title().should.equal('big')
    assert
      .dom('[data-test-list-inspector] [data-jn-inspector-pane] [data-test-segment-editor]')
      .exists()
    await auditA11y(assert)

    await click('[data-test-edit-segment="beta"]')
    assert.strictEqual(currentURL(), '/segments?sel=beta')
    await inspector().title().should.equal('beta')

    await inspector().press('Escape')
    assert.strictEqual(currentURL(), '/segments')

    await visit('/segments?sel=big')
    await inspector().title().should.equal('big')

    await click('[data-test-new-segment]')
    await inspector().title().should.equal('New segment')
  })

  test('Audience: an actor list and a group show in the inspector', async function (assert) {
    backend().groups.staff = () => false
    backend().audience.groups = [{ key: 'staff', description: 'People who work here.' }]
    await backend().seedSegment('development', 'partners', PARTNERS)
    await backend().seed('development', {
      key: 'a',
      gates: { expression: { Segment: 'partners' } },
    })
    await visit('/audience?view=lists')
    await inspector().isOpen().should.be.false()

    await click('[data-test-list-row="partners"] [data-test-list-count]')
    assert.strictEqual(currentURL(), '/audience?sel=list%3Apartners&view=lists')
    await inspector().label().should.equal('Audience')
    await inspector().title().should.equal('partners')
    await inspector().textOf('audience-actors').should.equal('org:2 org:4')
    await inspector().textOf('audience-used').should.contain('a')
    await auditA11y(assert)

    await visit('/audience?sel=list%3Apartners')
    await click('[data-test-group-row="staff"] [data-test-group-about]')
    await inspector().title().should.equal('staff')
    await inspector().textOf('audience-about').should.equal('People who work here.')

    await visit('/audience?sel=list:partners')
    await inspector().clickInPane('Open in Segments')
    assert.strictEqual(currentURL(), '/segments?sel=partners')
    await inspector().title().should.equal('partners')
  })

  test('Approvals: the first change opens in the inspector, with the reason and the decision', async function (assert) {
    backend().user = { id: 'eve' }
    await pendingApproval(backend(), 1, 'a')
    await pendingApproval(backend(), 2, 'b')
    await visit('/')
    await select('[data-test-environment]', 'regulated')
    // amy is an approver in the regulated environment. A new sign-in loads her.
    backend().user = { id: 'amy' }
    await (this.owner.lookup('service:session') as SessionService).load()
    await visit('/approvals')
    assert.strictEqual(
      currentURL(),
      '/approvals?sel=approval-1',
      'the queue opens its first change',
    )
    await inspector().label().should.equal('Approval')
    await inspector().title().should.equal('Save the flag a')
    await inspector().textOf('approval-diff').should.contain('"boolean": true')
    await auditA11y(assert)

    await click('[data-test-approval="approval-2"] .bd-muted')
    assert.strictEqual(currentURL(), '/approvals?sel=approval-2')
    await inspector().title().should.equal('Save the flag b')

    await fillIn('[data-test-decision-reason]', 'Fine by me')
    await inspector().clickInPane('Approve')
    assert.dom('[data-test-approval="approval-2"]').doesNotExist()
    await inspector().title().should.equal('Save the flag a')

    await inspector().press('Escape')
    assert.strictEqual(currentURL(), '/approvals')
    await visit('/approvals?sel=approval-1')
    await inspector().title().should.equal('Save the flag a')
  })
})
