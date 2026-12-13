import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import {
  click,
  currentURL,
  fillIn,
  findAll,
  focus,
  triggerEvent,
  triggerKeyEvent,
  visit,
} from '@ember/test-helpers'

import { addActor, auditA11y, field, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'

const ACTORS = '[data-test-fw-field="actors"]'
const INPUT = `${ACTORS} input`
const tokens = (scope = ACTORS) =>
  findAll(`${scope} [data-test-token]`).map(t => t.textContent!.replace(/\s+/g, ' ').trim())
const gates = async (backend: Backend, key = 'a') =>
  (await backend.store.load('development')).flags[key]!.gates
const save = async (reason = 'Why') => {
  await fillIn(field('reason'), reason)
  await click('[data-test-fw-submit]')
}

const PEOPLE = [
  { id: 'user:1', name: 'Ana Ferreira', note: 'ana@example.com' },
  { id: 'user:3', name: 'Chidi Okafor' },
  { id: 'org:2', name: 'Birch Logistics' },
]
/** A lookup of the host: by exact ids, or by text in the id or the name. */
const withLookup = (backend: Backend) => {
  backend.audience.lookupActors = ({ q = '', ids }) =>
    PEOPLE.filter(p =>
      ids ? ids.includes(p.id) : `${p.id} ${p.name}`.toLowerCase().includes(q.toLowerCase()),
    )
}

module('Acceptance | flag page', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('shows each actor as a chip, with the type, the id and the name', async function (assert) {
    withLookup(backend())
    await backend().seed('development', { key: 'a', gates: { actors: ['user:1', 'device:9'] } })
    await visit('/flags/a')

    assert.deepEqual(tokens(), ['user 1 Ana Ferreira ×', 'device 9 ×'])
    assert.dom(`${ACTORS} [data-test-token="user:1"] button`).hasAria('label', 'Remove user:1')
    assert.dom('[data-test-actor-count]').hasText('2 actors')
    await auditA11y(assert)
  })

  test('finds an actor by name, and adds it from the list', async function (assert) {
    withLookup(backend())
    await backend().seed('development', { key: 'a', gates: { actors: ['user:1'] } })
    await visit('/flags/a')
    assert.dom('[data-test-suggestions]').doesNotExist()

    await fillIn(INPUT, 'i')
    assert.deepEqual(
      findAll('[data-test-suggestion]').map(s => s.getAttribute('data-test-suggestion')),
      ['user:3', 'org:2'],
      'it leaves out an actor that is in the field',
    )
    assert.dom(INPUT).hasAria('expanded', 'true')

    await triggerKeyEvent(INPUT, 'keydown', 'ArrowDown')
    await triggerKeyEvent(INPUT, 'keydown', 'ArrowDown')
    assert.dom('[data-test-suggestion="org:2"]').hasAria('selected', 'true')
    await triggerKeyEvent(INPUT, 'keydown', 'Enter')
    assert.deepEqual(tokens(), ['user 1 Ana Ferreira ×', 'org 2 Birch Logistics ×'])
    assert.dom(INPUT).hasValue('')
    assert.dom('[data-test-suggestions]').doesNotExist()

    await fillIn(INPUT, 'chidi')
    await click('[data-test-suggestion="user:3"]')
    await save()
    assert.deepEqual(await gates(backend()), { actors: ['user:1', 'org:2', 'user:3'] })
  })

  test('adds a typed id with Enter, and a pasted list', async function (assert) {
    withLookup(backend())
    await backend().seed('development', { key: 'a' })
    await visit('/flags/a')

    await fillIn(INPUT, 'user:99')
    assert.dom('[data-test-add-as-typed]').includesText('user:99')
    await triggerKeyEvent(INPUT, 'keydown', 'Enter')
    assert.deepEqual(tokens(), ['user 99 ×'])
    assert.strictEqual(currentURL(), '/flags/a', 'Enter does not send the form')
    assert.dom('[data-test-fw-error]').doesNotExist()

    await triggerEvent(INPUT, 'paste', {
      clipboardData: { getData: () => 'user:3\norg:2, user:99 ,\n team-7' },
    })
    assert.deepEqual(tokens(), [
      'user 99 ×',
      'user 3 Chidi Okafor ×',
      'org 2 Birch Logistics ×',
      'team-7 ×',
    ])
    await save()
    assert.deepEqual(await gates(backend()), { actors: ['user:99', 'user:3', 'org:2', 'team-7'] })
  })

  test('removes a chip with its button, and the last chip with Backspace', async function (assert) {
    await backend().seed('development', {
      key: 'a',
      gates: { actors: ['user:1', 'user:2', 'user:3'] },
    })
    await visit('/flags/a')
    await click(`${ACTORS} [data-test-token="user:1"] button`)
    await triggerKeyEvent(INPUT, 'keydown', 'Backspace')
    assert.deepEqual(tokens(), ['user 2 ×'])

    await fillIn(INPUT, 'x')
    await triggerKeyEvent(INPUT, 'keydown', 'Backspace')
    assert.deepEqual(tokens(), ['user 2 ×'], 'Backspace in typed text removes no chip')
    await fillIn(INPUT, '')
    await save()
    assert.deepEqual(await gates(backend()), { actors: ['user:2'] })
  })

  test('with no actor lookup, the field has ids only and no list', async function (assert) {
    await backend().seed('development', { key: 'a', gates: { actors: ['user:1'] } })
    await visit('/flags/a')
    assert.deepEqual(tokens(), ['user 1 ×'])
    await fillIn(INPUT, 'an')
    assert.dom('[data-test-suggestions]').doesNotExist()
    await triggerKeyEvent(INPUT, 'keydown', 'Enter')
    assert.deepEqual(tokens(), ['user 1 ×', 'an ×'])
  })

  test('picks groups from the audience, and keeps a group that is not in code', async function (assert) {
    backend().groups.staff = () => false
    backend().groups.admins = () => false
    backend().audience.groups = [{ key: 'staff', description: 'People who work here.' }]
    await backend().seed('development', { key: 'a', gates: { groups: ['staff', 'old-crew'] } })
    await backend().seed('development', { key: 'b', gates: { groups: ['other-typo'] } })
    await visit('/flags/a')

    assert.deepEqual(
      findAll('[data-test-group]').map(row => [
        row.getAttribute('data-test-group'),
        row.querySelector('[role="checkbox"]')!.getAttribute('aria-checked'),
        row.querySelector('[data-test-group-source]')!.textContent!.trim(),
      ]),
      [
        ['admins', 'false', 'in code'],
        ['old-crew', 'true', 'not registered in code'],
        ['staff', 'true', 'in code'],
      ],
      'it does not offer a group that only another flag has, and that is not in code',
    )
    assert.dom('[data-test-group="staff"]').includesText('People who work here.')

    await click('[data-test-group="admins"] [role="checkbox"]')
    await save('Admins too')
    assert.deepEqual(await gates(backend()), { groups: ['staff', 'old-crew', 'admins'] })

    await click('[data-test-group="old-crew"] [role="checkbox"]')
    assert.dom('[data-test-group="old-crew"]').exists('the row stays, so the user can undo')
    await click('[data-test-group="staff"] [role="checkbox"]')
    await save('Admins only')
    assert.deepEqual(await gates(backend()), { groups: ['admins'] })

    await click('[data-test-manage-groups]')
    assert.strictEqual(currentURL(), '/audience')
  })

  test('with no audience API, the groups are names and the actors are ids', async function (assert) {
    backend().noAudience = true
    await backend().seed('development', {
      key: 'a',
      gates: { actors: ['user:1'], groups: ['staff'] },
    })
    await visit('/flags/a')
    assert.deepEqual(tokens(), ['user 1 ×'])
    assert.deepEqual(tokens('[data-test-fw-field="groups"]'), ['staff ×'])
    assert.dom('[data-test-group]').doesNotExist()
    assert.dom('[data-test-check]').doesNotExist()

    await addActor('admins', '[data-test-fw-field="groups"] input')
    await save()
    assert.deepEqual(await gates(backend()), { actors: ['user:1'], groups: ['staff', 'admins'] })
  })

  test('has a switch for enabled and for on for everyone', async function (assert) {
    await backend().seed('development', { key: 'a' })
    await visit('/flags/a')
    assert.dom('[data-test-header-enabled]').hasAria('checked', 'true')
    assert.dom(field('everyone', '[role="switch"]')).hasAria('checked', 'false')
    assert
      .dom('[data-test-fw-field="everyone"]')
      .includesText('the audience and the rollout below do not apply')

    await click(field('everyone', '[role="switch"]'))
    await click('[data-test-header-enabled]')
    await save()
    assert.deepEqual((await backend().store.load('development')).flags.a, {
      key: 'a',
      enabled: false,
      gates: { boolean: true },
    })
  })

  test('ties each rollout slider to its number field', async function (assert) {
    await backend().seed('development', { key: 'a', gates: { percentageOfActors: 25 } })
    await visit('/flags/a')
    const slider = field('percentageOfActors', '[role="slider"]')
    assert.dom(slider).hasAria('valuenow', '25')
    assert.dom(slider).hasAria('label', 'Percentage of actors')

    await fillIn(field('percentageOfActors'), '40.125')
    assert.dom(slider).hasAria('valuenow', '40.125')
    await focus(slider)
    await triggerKeyEvent(slider, 'keydown', 'ArrowRight')
    assert.dom(field('percentageOfActors')).hasValue('41')

    await fillIn(field('percentageOfTime'), '0.5')
    await save()
    assert.deepEqual(await gates(backend()), { percentageOfActors: 41, percentageOfTime: 0.5 })

    await fillIn(field('percentageOfTime'), '101')
    await save()
    assert.dom('[data-test-fw-field="percentageOfTime"] [data-test-fw-error]').exists()
  })

  test('counts the changed fields, and discards them', async function (assert) {
    await backend().seed('development', { key: 'a', owner: 'Search Team' })
    await visit('/flags/a')
    assert.dom('[data-test-changes]').hasText('No changes')

    await click(field('everyone', '[role="switch"]'))
    await addActor('user:1')
    assert.dom('[data-test-changes]').hasText('2 changes not saved')
    await fillIn(field('owner'), 'Other')
    await fillIn(field('reason'), 'Not this time')
    assert.dom('[data-test-changes]').hasText('3 changes not saved')

    await click('[data-test-discard]')
    assert.dom('[data-test-changes]').hasText('No changes')
    assert.dom(field('everyone', '[role="switch"]')).hasAria('checked', 'false')
    assert.deepEqual(tokens(), [])
    assert.dom(field('owner')).hasValue('Search Team')
    assert.dom(field('reason')).hasValue('')
    assert.strictEqual((await backend().store.auditLog('development')).length, 1)
  })

  test('says who gets the flag now, in plain words', async function (assert) {
    await backend().seed('development', {
      key: 'a',
      owner: 'Search Team',
      gates: { actors: ['user:1'], groups: ['staff'], percentageOfActors: 25 },
    })
    await visit('/flags/a')
    assert.deepEqual(
      findAll('[data-test-who] li').map(li => li.textContent!.replace(/\s+/g, ' ').trim()),
      ['1 actor by id', '1 group: staff', '25% of all other actors'],
    )
    assert.dom('[data-test-flag-owner]').hasText('owner: Search Team')
  })

  test('checks one actor, and says why the flag is on or off', async function (assert) {
    backend().groups.staff = actor => actor.id === 'user:7'
    await backend().seed('development', {
      key: 'a',
      gates: { actors: ['user:1'], groups: ['staff'] },
    })
    await visit('/flags/a')
    assert.dom('[data-test-check-hint]').includesText('id only')

    await fillIn('[data-test-check-actor]', 'user:1')
    await click('[data-test-check]')
    assert.dom('[data-test-check-result]').hasText('On. The actor is in the actor list.')

    await fillIn('[data-test-check-actor]', 'user:7')
    await triggerKeyEvent('[data-test-check-actor]', 'keydown', 'Enter')
    assert.dom('[data-test-check-result]').hasText('On. The actor is in the group "staff".')
    assert.dom('[data-test-fw-error]').doesNotExist('Enter does not send the form')

    await fillIn('[data-test-check-actor]', 'user:2')
    await click('[data-test-check]')
    assert.dom('[data-test-check-result]').includesText('Off.')
  })

  test('a viewer sees the audience but cannot change it', async function (assert) {
    backend().user = { id: 'val' }
    backend().groups.staff = () => false
    await backend().seed('development', {
      key: 'a',
      gates: { actors: ['user:1'], groups: ['staff'] },
    })
    await visit('/flags/a')
    assert.deepEqual(tokens(), ['user 1'], 'a chip has no remove button')
    assert.dom(INPUT).isDisabled()
    assert.dom('[data-test-group="staff"] [role="checkbox"]').isDisabled()
    assert.dom('[data-test-header-enabled]').isDisabled()
    assert.dom(field('percentageOfActors')).isDisabled()
    assert.dom('[data-test-discard]').doesNotExist()
    assert.dom('[data-test-check]').exists('a viewer can check an actor')
  })
})
