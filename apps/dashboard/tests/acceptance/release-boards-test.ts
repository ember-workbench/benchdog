import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import {
  click,
  currentRouteName,
  currentURL,
  fillIn,
  select,
  triggerKeyEvent,
  visit,
} from '@ember/test-helpers'

import type SessionService from 'benchdog-dashboard/services/session'

import { auditA11y, field, setupBackend, chooseServing } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { ListInspectorHarness } from '../harnesses/inspector.ts'
import { WorkspaceHarness } from '../harnesses/workspace.ts'

const inspector = () => new ListInspectorHarness()
const page = () => new WorkspaceHarness()

/** A change by eve that waits for a second person in the regulated environment. */
async function pending(backend: Backend, key: string, gates: object, reason = 'Staging is clean') {
  await backend.approvals.create({
    id: `approval-${key}`,
    environment: 'regulated',
    state: 'pending',
    requestedBy: 'eve',
    requestedAt: new Date().toISOString(),
    reason,
    decidedBy: null,
    change: { kind: 'putFlag', flag: { key, gates } },
  })
}

/** Opens the regulated (protected) environment as amy, an approver there. */
async function asApprover(context: { owner: { lookup(name: string): unknown } }, backend: Backend) {
  await visit('/')
  await select('[data-test-environment]', 'regulated')
  backend.user = { id: 'amy' }
  await (context.owner.lookup('service:session') as SessionService).load()
}

// The console workspace PRD (2026-12-07), WI-10: the RELEASE pages to their boards.
module('Acceptance | release boards', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('Flags: the rollout bar, the pending badge, Changed and Tags (A1-Flags)', async function (assert) {
    await backend().seed('regulated', {
      key: 'new-checkout',
      owner: 'Payments Team',
      tags: ['client'],
      gates: { percentageOfActors: 25 },
    })
    await backend().seed('regulated', { key: 'dark-mode', gates: { boolean: true } })
    await pending(backend(), 'new-checkout', { percentageOfActors: 50 })
    await asApprover(this, backend())
    await visit('/')

    await page()
      .columns()
      // The host has an Observe store, so the list has Exposures 24 h (the console API data PRD).
      .should.eql([
        'Flag',
        'State',
        'Rollout',
        'Owner',
        'Exposures 24 h',
        'Last used',
        'Changed',
        'Tags',
      ])
    await page()
      .cells('flag', 'new-checkout')
      .should.eql([
        'new-checkout Show',
        '25% of actors 1 pending',
        '',
        'Payments Team',
        '—',
        'never',
        'now',
        'client',
      ])
    assert
      .dom('[data-test-flag="new-checkout"] [data-test-rollout-bar]')
      .hasAttribute('aria-label', 'on 25%, off 75%')
    assert.dom('[data-test-flag="dark-mode"] [data-test-pending]').doesNotExist()
    await auditA11y(assert)
  })

  test('Flags: the inspector has tabs, the pending change with Approve, Serving now and the rules', async function (assert) {
    await backend().seed('regulated', {
      key: 'new-checkout',
      gates: { percentageOfActors: 25 },
      rules: [{ id: 'staff', expression: { Segment: 'staff' }, serve: { variation: 'on' } }],
    })
    await pending(backend(), 'new-checkout', { percentageOfActors: 50 })
    await asApprover(this, backend())
    await visit('/?sel=new-checkout')

    await inspector().badge().should.equal('1 rule · 25% of actors')
    await inspector().tabs().should.eql(['[Overview]', 'Targeting', 'Usage', 'History · 1'])
    await inspector().textOf('pending-change').should.contain('Save the flag new-checkout')
    await inspector().textOf('pending-change').should.contain('“Staging is clean”')
    await inspector().textOf('serving-now').should.equal('on 25% off 75%')
    await inspector().textOf('short-rules').should.equal('if the actor is in staff → on')
    await auditA11y(assert)

    await inspector().selectTab('Targeting')
    assert.strictEqual(currentURL(), '/?sel=new-checkout&tab=targeting')
    await inspector().textOf('targeting').should.contain('staff')
    await inspector().selectTab('Overview')

    await fillIn('[data-test-pending-reason]', 'Looks good')
    await inspector().clickInPane('Approve')
    await inspector().textOf('pending-change').should.equal('')
    await inspector().textOf('serving-now').should.equal('on 50% off 50%')

    await inspector().selectTab('History · 2')
    assert.strictEqual(currentURL(), '/?sel=new-checkout&tab=history')
    await inspector().textOf('flag-history').should.contain('amy')
  })

  test('Flags: a person who cannot approve sees who must decide, and a link to the diff', async function (assert) {
    backend().user = { id: 'eve' }
    await backend().seed('regulated', { key: 'a' })
    await pending(backend(), 'a', { boolean: true })
    await visit('/')
    await select('[data-test-environment]', 'regulated')
    await visit('/?sel=a')
    await inspector()
      .textOf('pending-change')
      .should.contain('Another person must decide your request.')
    assert.dom('[data-test-pending-reason]').doesNotExist()
    await inspector().clickInPane('Review the diff')
    assert.strictEqual(currentURL(), '/approvals?sel=approval-a')
  })

  test('Approvals: a table, the chips, and a diff in the inspector (A-R5-Approvals)', async function (assert) {
    await backend().seed('regulated', { key: 'new-checkout', gates: { percentageOfActors: 25 } })
    await pending(backend(), 'new-checkout', { percentageOfActors: 50 })
    await backend().approvals.create({
      id: 'approval-segment',
      environment: 'regulated',
      state: 'pending',
      requestedBy: 'amy',
      requestedAt: new Date(Date.now() + 1).toISOString(),
      reason: 'UK beta',
      decidedBy: null,
      change: {
        kind: 'putSegment',
        name: 'beta',
        expression: { Equal: [{ Property: 'beta' }, true] },
      },
    })
    await asApprover(this, backend())
    await visit('/approvals')

    await page().columns().should.eql(['Change', 'Kind', 'Asked by', 'Reason', 'Waiting'])
    await page()
      .cells('approval', 'approval-new-checkout')
      .should.eql(['Save the flag new-checkout', 'Flag', 'eve', 'Staging is clean', 'now'])
    await page().chips().should.eql(['[Pending · 2]', 'Approved', 'Rejected', 'Mine · 1'])
    await page().keyHints().should.equal('J K move · Esc close inspector')

    await inspector().badge().should.equal('Pending')
    await inspector().tabs().should.eql(['[Diff]', 'Flag'])
    await inspector()
      .textOf('approval-diff')
      .should.equal(
        '{ "key": "new-checkout", "gates": { - "percentageOfActors": 25 + "percentageOfActors": 50 } }',
      )
    await auditA11y(assert)

    await inspector().selectTab('Flag')
    await inspector().textOf('approval-change').should.contain('"percentageOfActors": 50')

    await page().chip('Mine · 1')
    assert.dom('[data-test-approval]').exists({ count: 1 })
    await page()
      .cells('approval', 'approval-segment')
      .should.eql(['Save the segment beta', 'Segment', 'amy', 'UK beta', 'now'])
    await visit('/approvals?sel=approval-segment')
    await inspector().tabs().should.eql(['[Diff]', 'Segment'])
    await inspector().textOf('approval-own').should.equal('You cannot approve your own change.')
  })

  // Console API data PRD, FR-7 (WI-6): the decided requests, with who decided and when.
  test('Approvals: the Approved and Rejected chips show the decided requests (FR-7)', async function (assert) {
    await pending(backend(), 'a', { boolean: true })
    await pending(backend(), 'b', { boolean: true })
    await backend().approvals.decide('regulated', 'approval-b', {
      state: 'rejected',
      decidedBy: 'amy',
      decisionReason: 'not now',
      decidedAt: new Date().toISOString(),
    })
    // A request that was applied before the decision time existed.
    await backend().approvals.create({
      id: 'approval-old',
      environment: 'regulated',
      state: 'applied',
      requestedBy: 'eve',
      requestedAt: new Date().toISOString(),
      reason: 'Old change',
      decidedBy: 'bo',
      decisionReason: 'fine',
      change: { kind: 'putFlag', flag: { key: 'old', gates: {} } },
    })
    await asApprover(this, backend())
    await visit('/approvals')
    await page().chips().should.eql(['[Pending · 1]', 'Approved', 'Rejected', 'Mine · 0'])

    await page().chip('Rejected')
    assert.true(currentURL().includes('chip=rejected'))
    await page()
      .columns()
      .should.eql(['Change', 'Kind', 'Asked by', 'Decided by', 'Reason', 'Decided'])
    await page()
      .cells('approval', 'approval-b')
      .should.eql(['Save the flag b', 'Flag', 'eve', 'amy', 'not now', 'now'])
    assert.dom('[data-test-approval]').exists({ count: 1 })
    await auditA11y(assert)

    await visit('/approvals?chip=rejected&sel=approval-b')
    await inspector().badge().should.equal('Rejected')
    await inspector().textOf('approval-decision').should.contain('Rejected by amy')
    await inspector().textOf('approval-decision').should.contain('“not now”')
    assert.dom('[data-test-approve]').doesNotExist()

    await page().chip('Approved')
    await page()
      .cells('approval', 'approval-old')
      .should.eql(['Save the flag old', 'Flag', 'eve', 'bo', 'fine', '—'])
    await page()
      .titles('decided-unknown')
      .should.eql(['This request was decided before Benchdog kept the decision time'])
  })

  test('Segments: the pane fits, and the list has search, Kind and tabs (A-R3-Segments)', async function (assert) {
    await backend().seedSegment('development', 'beta-testers', {
      All: [
        { Equal: [{ Property: 'beta' }, true] },
        { Equal: [{ Property: 'country' }, 'a-long-country-name-for-the-row'] },
      ],
    })
    await backend().seedSegment('development', 'partners', {
      Any: [{ Equal: [{ Property: 'flipper_id' }, 'org:2'] }],
    })
    await visit('/segments')
    await page().columns().should.eql(['Segment', 'Kind', 'Matches', 'Used by'])
    await page()
      .cells('segment-row', 'partners')
      .should.eql(['partners', 'Actor list', '1 actor', 'Not used'])

    await page().type('beta')
    assert.dom('[data-test-segment-row]').exists({ count: 1 })
    assert.strictEqual(currentURL(), '/segments?q=beta')

    await click('[data-test-edit-segment="beta-testers"]')
    await inspector().title().should.equal('beta-testers')
    await inspector().tabs().should.eql(['[Edit]', 'History · 1'])
    await inspector().overflows().should.eql([])
    await auditA11y(assert)

    await inspector().selectTab('History · 1')
    await inspector().textOf('segment-history').should.contain('seed')
  })

  test('Audience: one table at a time, behind tabs (A-R4-Audience)', async function (assert) {
    backend().groups.staff = () => false
    backend().audience.groups = [{ key: 'staff', description: 'People who work here.' }]
    backend().audience.actorTypes = [{ type: 'user', label: 'A person' }]
    await backend().seedSegment('development', 'partners', {
      Any: [{ Equal: [{ Property: 'flipper_id' }, 'org:2'] }],
    })
    await visit('/audience')
    await page().pageTabs().should.eql(['[Groups · 1]', 'Actor lists · 1', 'Actor types · 1'])
    assert.dom('[data-test-group-row="staff"]').exists()
    assert.dom('[data-test-list-row]').doesNotExist()
    await page().toolbarActions().should.eql([])
    await auditA11y(assert)

    await page().pageTab('Actor lists · 1')
    assert.strictEqual(currentURL(), '/audience?view=lists')
    assert.dom('[data-test-group-row]').doesNotExist()
    assert.dom('[data-test-list-row="partners"]').exists()
    await page().toolbarActions().should.eql(['New actor list'])

    await page().pageTab('Actor types · 1')
    assert.dom('[data-test-actor-type="user"]').exists()
    assert.dom('[data-test-list-row]').doesNotExist()
  })

  test('New flag: Cancel, the close icon, ⌘↵, the help box and a multi-line reason (A-R2-NewFlag)', async function (assert) {
    await backend().seed('development', { key: 'dark-mode' })
    await visit('/new')
    await inspector().title().should.equal('New flag')
    await inspector().headerControls().should.eql(['Close the inspector'])
    assert.dom(field('reason', 'textarea')).exists('the reason has more than one line')
    await inspector().textOf('new-flag-next').should.contain('The new flag opens on its page.')
    await auditA11y(assert)

    await inspector().clickInPane('Cancel')
    assert.strictEqual(currentURL(), '/')

    await visit('/new')
    await fillIn(field('key'), 'one-click-reorder')
    await fillIn(field('reason', 'textarea'), 'Reorder from the order history page.')
    await triggerKeyEvent(field('reason', 'textarea'), 'keydown', 'Enter', { metaKey: true })
    assert.strictEqual(currentRouteName(), 'flag')
    assert.strictEqual(currentURL(), '/flags/one-click-reorder')
  })

  test('Flag page: the breadcrumb, the pills, the header switch and the board tabs (A-R1-Flag)', async function (assert) {
    await backend().seed('regulated', {
      key: 'new-checkout',
      owner: 'Payments Team',
      gates: { percentageOfActors: 25 },
    })
    await pending(backend(), 'new-checkout', { percentageOfActors: 50 })
    await asApprover(this, backend())
    backend().user = { id: 'alice' }
    await (this.owner.lookup('service:session') as SessionService).load()
    await visit('/flags/new-checkout')

    assert.dom('[data-test-breadcrumb] a').hasText('Flags')
    assert.dom('[data-test-flag-key]').hasText('new-checkout')
    assert.dom('[data-test-state]').hasText('25% of actors')
    assert.dom('[data-test-pending-pill]').hasText('1 pending change')
    assert.dom('[data-test-header-save]').hasText('Save as change request')
    await page()
      .pageTabs()
      .should.eql(['[Targeting]', 'Variations', 'Schedule', 'Usage', 'Code references', 'History'])
    await auditA11y(assert)

    await chooseServing('off')
    await fillIn('[data-test-off-reason]', 'Turn it off for the audit')
    await click('[data-test-ask-off]')
    assert.dom('[data-test-notice]').includesText('Sent for approval')
    assert.strictEqual(
      (await backend().approvals.list('regulated', 'pending')).at(-1)?.change.kind,
      'putFlag',
    )

    await page().pageTab('History')
    assert.strictEqual(currentURL(), '/flags/new-checkout?tab=history')
    assert.dom('[data-test-entry]').exists()
  })

  test('Flag page: each rule has a View and Edit toggle', async function (assert) {
    await backend().seed('development', {
      key: 'a',
      rules: [{ id: 'staff', expression: { Segment: 'staff' }, serve: { variation: 'on' } }],
    })
    await visit('/flags/a')
    assert.dom('[data-test-rule="0"] [data-test-view-rule]').hasAria('pressed', 'true')
    assert.dom('[data-test-rule="0"] [data-test-edit-rule]').hasAria('pressed', 'false')
    await click('[data-test-rule="0"] [data-test-edit-rule]')
    assert.dom('[data-test-rule="0"] [data-test-edit-rule]').hasAria('pressed', 'true')
    assert.dom('[data-test-rule="0"] [data-test-rule-id]').exists()
    await click('[data-test-rule="0"] [data-test-view-rule]')
    assert.dom('[data-test-rule="0"] [data-test-rule-id]').doesNotExist()
  })

  test('Flag page: the Variations card edits the variations through the PUT (FW-2)', async function (assert) {
    await backend().seed('development', {
      key: 'theme',
      type: 'string',
      variations: [
        { key: 'light', value: 'light' },
        { key: 'dark', value: 'dark' },
      ],
      offVariation: 'light',
      onVariation: 'dark',
    })
    await visit('/flags/theme?tab=variations')
    assert.dom('[data-test-variation]').exists({ count: 2 })
    assert.dom('[data-test-variation="0"] [data-test-off-variation]').isChecked()
    assert.dom('[data-test-variation="1"] [data-test-on-variation]').isChecked()
    await auditA11y(assert)

    await click('[data-test-add-variation]')
    await fillIn('[data-test-variation="2"] [data-test-variation-key]', 'blue')
    await fillIn('[data-test-variation="2"] [data-test-variation-value]', '"blue"')
    await click('[data-test-variation="1"] [data-test-off-variation]')
    await click('[data-test-variation="2"] [data-test-on-variation]')
    await fillIn('[data-test-variations-reason]', 'Add the blue theme')
    await click('[data-test-save-variations]')
    assert.dom('[data-test-notice]').hasText('Saved.')
    const flag = (await backend().store.load('development')).flags.theme!
    assert.deepEqual(flag.variations, [
      { key: 'light', value: 'light' },
      { key: 'dark', value: 'dark' },
      { key: 'blue', value: 'blue' },
    ])
    assert.strictEqual(flag.offVariation, 'dark')
    assert.strictEqual(flag.onVariation, 'blue')

    await fillIn('[data-test-variation="2"] [data-test-variation-value]', '{bad')
    await fillIn('[data-test-variations-reason]', 'Break it')
    await click('[data-test-save-variations]')
    assert.dom('[data-test-variations-problems]').includesText('blue')
  })

  test('Flag page: a new variation key that starts with the off key does not take the off value', async function (assert) {
    await backend().seed('development', {
      key: 'theme',
      type: 'string',
      variations: [
        { key: 'light', value: 'light' },
        { key: 'dark', value: 'dark' },
      ],
      offVariation: 'light',
      onVariation: 'dark',
    })
    await visit('/flags/theme?tab=variations')
    await click('[data-test-add-variation]')
    // The user types `light-2 `: the key is `light` for a moment.
    await fillIn('[data-test-variation="2"] [data-test-variation-key]', 'light')
    await fillIn('[data-test-variation="2"] [data-test-variation-key]', 'light-2 ')
    await fillIn('[data-test-variation="2"] [data-test-variation-value]', '"light 2"')
    assert.dom('[data-test-variation="0"] [data-test-off-variation]').isChecked()
    await click('[data-test-variation="2"] [data-test-on-variation]')
    await fillIn('[data-test-variations-reason]', 'Add a second light theme')
    await click('[data-test-save-variations]')
    assert.dom('[data-test-notice]').hasText('Saved.')
    const flag = (await backend().store.load('development')).flags.theme!
    assert.strictEqual(flag.offVariation, 'light')
    assert.strictEqual(flag.onVariation, 'light-2')
  })

  test('Flag page: the Schedule card adds and removes a step through the PUT (FW-2)', async function (assert) {
    await backend().seed('development', { key: 'a', gates: { percentageOfActors: 25 } })
    await visit('/flags/a?tab=schedule')
    assert.dom('[data-test-schedule-empty]').exists()
    await auditA11y(assert)

    await fillIn('[data-test-step-at]', '2030-12-08T09:00')
    await select('[data-test-step-kind]', 'rollout')
    await fillIn('[data-test-step-percent]', '100')
    await click('[data-test-add-step]')
    await fillIn('[data-test-schedule-reason]', 'Go to 100% on Monday')
    await click('[data-test-save-schedule]')
    const flag = (await backend().store.load('development')).flags.a!
    assert.deepEqual(flag.schedule, [
      {
        at: new Date('2030-12-08T09:00').toISOString(),
        set: { gates: { percentageOfActors: 100 } },
      },
    ])
    assert.dom('[data-test-step="0"]').includesText('100% of actors')

    await click('[data-test-step="0"] [data-test-remove-step]')
    await fillIn('[data-test-schedule-reason]', 'Not yet')
    await click('[data-test-save-schedule]')
    assert.strictEqual((await backend().store.load('development')).flags.a!.schedule, undefined)
  })

  test('Flag page: the Targeting tab shows the prerequisites, read-only', async function (assert) {
    await backend().seed('development', { key: 'base' })
    await backend().seed('development', {
      key: 'a',
      prerequisites: [{ flag: 'base', variation: 'on' }],
    })
    await backend().seed('development', { key: 'b' })
    await visit('/flags/a')
    assert.dom('[data-test-prerequisite="base"]').hasText('base must serve on')
    await auditA11y(assert)
    await click('[data-test-prerequisite="base"] a')
    assert.strictEqual(currentURL(), '/flags/base')
    await visit('/flags/b')
    assert.dom('[data-test-prerequisites]').includesText('None')
  })
})
