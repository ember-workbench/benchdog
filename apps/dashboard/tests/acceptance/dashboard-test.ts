import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { click, currentRouteName, fillIn, find, findAll, select, visit } from '@ember/test-helpers'

import { addActor, auditA11y, field, setupBackend, chooseServing } from '../helpers.ts'

module('Acceptance | dashboard', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('lists the flags with who gets each one, and searches them', async function (assert) {
    await backend().seed('development', {
      key: 'new-checkout',
      gates: { percentageOfActors: 25 },
      tags: ['client'],
    })
    await backend().seed('development', { key: 'dark-mode', gates: { boolean: true } })
    await backend().seed('development', { key: 'old-search', enabled: false })
    await visit('/')

    assert.deepEqual(
      findAll('[data-test-flag]').map(row => [
        row.getAttribute('data-test-flag'),
        row.querySelector('[data-test-state]')!.textContent!.trim(),
      ]),
      [
        ['dark-mode', 'Everyone'],
        ['new-checkout', '25% of actors'],
        ['old-search', 'Nobody, killed'],
      ],
    )
    assert.dom('[data-test-user]').includesText('alice')
    await auditA11y(assert)

    await fillIn('[data-test-search]', 'client')
    assert.deepEqual(
      findAll('[data-test-flag]').map(r => r.getAttribute('data-test-flag')),
      ['new-checkout'],
    )
    await fillIn('[data-test-search]', 'nothing')
    assert.dom('[data-test-empty]').hasText('No flag matches "nothing".')
  })

  test('shows the owner of each flag, and searches by owner', async function (assert) {
    await backend().seed('development', { key: 'new-checkout', owner: 'Payments Team' })
    await backend().seed('development', { key: 'dark-mode', owner: 'ana@example.com' })
    await backend().seed('development', { key: 'old-search' })
    await visit('/')

    assert.deepEqual(
      findAll('[data-test-flag]').map(row => [
        row.getAttribute('data-test-flag'),
        row.querySelector('[data-test-owner]')!.textContent!.trim(),
      ]),
      [
        ['dark-mode', 'ana@example.com'],
        ['new-checkout', 'Payments Team'],
        ['old-search', 'No owner'],
      ],
    )
    await fillIn('[data-test-search]', 'payments')
    assert.deepEqual(
      findAll('[data-test-flag]').map(r => r.getAttribute('data-test-flag')),
      ['new-checkout'],
    )
  })

  test('switches the environment', async function (assert) {
    await backend().seed('production', { key: 'prod-only' })
    await visit('/')
    assert.dom('[data-test-empty]').hasText('No flags in development yet.')
    await select('[data-test-environment]', 'production')
    assert.dom('[data-test-flag="prod-only"]').exists()
  })

  test('creates a flag, then opens it', async function (assert) {
    await visit('/')
    await click('[data-test-new-flag]')
    await fillIn(field('key'), 'new-checkout')
    await click(field('client', 'input'))
    await fillIn(field('reason'), 'Start the new checkout')
    await click('[data-test-fw-submit]')

    assert.strictEqual(currentRouteName(), 'flag')
    assert.dom('[data-test-flag-key]').hasText('new-checkout')
    const [entry] = await backend().store.auditLog('development')
    assert.deepEqual(
      { action: entry!.action, source: entry!.source, reason: entry!.reason, actor: entry!.actor },
      {
        action: 'flag.create',
        source: 'dashboard',
        reason: 'Start the new checkout',
        actor: { id: 'alice', name: 'Alice' },
      },
    )
    assert.deepEqual((await backend().store.load('development')).flags['new-checkout'], {
      key: 'new-checkout',
      tags: ['client'],
    })
  })

  test('creates a flag with an owner', async function (assert) {
    await visit('/new')
    await fillIn(field('key'), 'new-checkout')
    await fillIn(field('owner'), 'Payments Team')
    await fillIn(field('reason'), 'Start the new checkout')
    await click('[data-test-fw-submit]')

    assert.strictEqual(currentRouteName(), 'flag')
    assert.deepEqual((await backend().store.load('development')).flags['new-checkout'], {
      key: 'new-checkout',
      owner: 'Payments Team',
    })
  })

  test('changes the owner on the flag page, with an audit entry', async function (assert) {
    await backend().seed('development', {
      key: 'a',
      owner: 'Search Team',
      gates: { boolean: true },
    })
    await visit('/flags/a')
    assert.dom(field('owner')).hasValue('Search Team')

    await fillIn(field('owner'), 'payments@example.com')
    await fillIn(field('reason'), 'Payments owns it now')
    await click('[data-test-fw-submit]')

    assert.dom('[data-test-notice]').hasText('Saved.')
    assert.deepEqual((await backend().store.load('development')).flags.a, {
      key: 'a',
      owner: 'payments@example.com',
      gates: { boolean: true },
    })
    const entry = (await backend().store.auditLog('development')).at(-1)!
    assert.strictEqual(entry.reason, 'Payments owns it now')
    assert.strictEqual(entry.after?.owner, 'payments@example.com')

    await fillIn(field('owner'), '')
    await fillIn(field('reason'), 'No owner')
    await click('[data-test-fw-submit]')
    assert.notOk('owner' in (await backend().store.load('development')).flags.a!)
  })

  test('refuses a bad key before it calls the API', async function (assert) {
    await visit('/new')
    await fillIn(field('key'), 'New Checkout')
    await fillIn(field('reason'), 'x')
    await click('[data-test-fw-submit]')
    assert.dom('[data-test-fw-field="key"] [data-test-fw-error]').exists()
    assert.deepEqual(await backend().store.auditLog('development'), [])
  })

  test('edits the gates, and keeps the fields that the form does not show', async function (assert) {
    await backend().seed('development', {
      key: 'theme',
      type: 'string',
      variations: [
        { key: 'a', value: 'a' },
        { key: 'b', value: 'b' },
      ],
      offVariation: 'a',
      onVariation: 'b',
      gates: { actors: ['user:1'] },
    })
    await visit('/flags/theme')
    assert.dom('[data-test-variation]').exists({ count: 2 })

    await addActor('user:2')
    await fillIn(field('percentageOfActors'), '25')
    await fillIn(field('reason'), 'Ramp to 25%')
    await click('[data-test-fw-submit]')

    assert.dom('[data-test-notice]').hasText('Saved.')
    assert.dom('[data-test-state]').hasText('25% of actors, plus 2 actors')
    const saved = (await backend().store.load('development')).flags.theme!
    assert.deepEqual(saved.gates, { actors: ['user:1', 'user:2'], percentageOfActors: 25 })
    assert.strictEqual(saved.variations?.length, 2)
    assert.dom('[data-test-entry="2"]').includesText('Ramp to 25%')
  })

  test('needs a reason to save', async function (assert) {
    await backend().seed('development', { key: 'a' })
    await visit('/flags/a')
    await chooseServing('everyone')
    await click('[data-test-fw-submit]')
    assert.dom('[data-test-fw-field="reason"] [data-test-fw-error]').exists()
    assert.strictEqual((await backend().store.auditLog('development')).length, 1)
  })

  test('tells the user when someone else changed the flag', async function (assert) {
    await backend().seed('development', { key: 'a' })
    await visit('/flags/a')
    await backend().seed('development', { key: 'a', gates: { boolean: true } })
    await fillIn(field('reason'), 'mine')
    await click('[data-test-fw-submit]')
    assert.dom('[data-test-error]').includesText('Someone changed this flag')
    assert.deepEqual((await backend().store.load('development')).flags.a!.gates, { boolean: true })
  })

  test('kills a flag, with a reason', async function (assert) {
    await backend().seed('development', { key: 'a', gates: { boolean: true } })
    await visit('/flags/a')
    await chooseServing('off')
    await click('[data-test-turn-off-now]')
    assert.dom('[data-test-off-error]').includesText('Say why')

    await fillIn('[data-test-off-reason]', 'Incident 42')
    await click('[data-test-turn-off-now]')
    assert.dom('[data-test-state]').hasText('Nobody, killed')
    const log = await backend().store.auditLog('development')
    assert.strictEqual(log.at(-1)!.action, 'flag.kill')
  })

  test('the reason for an action does not go to another flag', async function (assert) {
    await backend().seed('development', { key: 'a', gates: { boolean: true } })
    await backend().seed('development', { key: 'b', gates: { boolean: true } })
    await visit('/flags/a')
    await fillIn('[data-test-action-reason]', 'Incident 42')
    await visit('/flags/b')
    assert.dom('[data-test-flag-key]').hasText('b')
    assert.dom('[data-test-action-reason]').hasValue('')
  })

  test('a notice does not stay on the flag of another environment', async function (assert) {
    await backend().seed('development', { key: 'a', gates: { boolean: true } })
    await visit('/flags/a')
    await fillIn('[data-test-action-reason]', 'Ship it')
    await click('[data-test-promote]')
    assert.dom('[data-test-notice]').hasText('Copied to production.')
    await select('[data-test-environment]', 'production')
    assert.dom('[data-test-flag-key]').hasText('a')
    assert.dom('[data-test-notice]').doesNotExist()
  })

  test('promotes a flag to the next environment', async function (assert) {
    await backend().seed('development', { key: 'a', gates: { percentageOfActors: 10 } })
    await visit('/flags/a')
    await fillIn('[data-test-action-reason]', 'Ship it')
    await click('[data-test-promote]')
    assert.dom('[data-test-notice]').hasText('Copied to production.')
    assert.deepEqual((await backend().store.load('production')).flags.a, {
      key: 'a',
      gates: { percentageOfActors: 10 },
    })
  })

  test('a viewer can read but not change', async function (assert) {
    backend().user = { id: 'val' }
    await backend().seed('development', { key: 'a' })
    await visit('/')
    assert.dom('[data-test-new-flag]').doesNotExist()
    await click('[data-test-flag="a"] a')
    assert.dom('[data-test-fw-submit]').doesNotExist()
    await chooseServing('off')
    assert.dom('[data-test-serving-off]').doesNotExist()
    assert.dom(field('actors')).isDisabled()
  })

  test('an editor of development cannot promote to production', async function (assert) {
    backend().user = { id: 'eve' }
    await backend().seed('development', { key: 'a' })
    await visit('/flags/a')
    await chooseServing('off')
    assert.dom('[data-test-turn-off-now]').exists()
    assert.dom('[data-test-promote]').doesNotExist()
  })

  test('the audit log shows every change and a valid chain', async function (assert) {
    await backend().seed('development', { key: 'a' })
    await backend().seed('development', { key: 'b' })
    await visit('/audit')
    assert.dom('[data-test-chain="valid"]').exists()
    assert.deepEqual(
      findAll('[data-test-entry]').map(e => e.getAttribute('data-test-entry')),
      ['2', '1'],
    )
    assert.ok(find('[data-test-entry="1"]')!.textContent!.includes('flag.create'))
    await auditA11y(assert)
  })
})
