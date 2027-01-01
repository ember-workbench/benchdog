import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { click, currentURL, findAll, visit } from '@ember/test-helpers'

import { auditA11y, setupBackend } from '../helpers.ts'

const id = (value: string) => ({ Equal: [{ Property: 'flipper_id' }, value] })
const PARTNERS = { Any: [id('org:2'), id('org:4')] }
const lists = () =>
  findAll('[data-test-list-row]').map(row => [
    row.getAttribute('data-test-list-row'),
    row.querySelector('[data-test-list-count]')!.textContent!.trim(),
    row.querySelector('[data-test-list-used]')!.textContent!.replace(/\s+/g, ' ').trim(),
  ])

module('Acceptance | audience', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('lists the groups, with the source and the flags that use each one', async function (assert) {
    backend().groups.staff = actor => actor.id === 'user:1'
    backend().groups.admins = () => false
    backend().audience.groups = [{ key: 'staff', description: 'People who work here.' }]
    await backend().seed('development', { key: 'a', gates: { groups: ['staff', 'old-crew'] } })
    await backend().seed('development', { key: 'b', gates: { groups: ['staff'] } })
    await visit('/')
    await click('[data-test-nav-audience]')

    assert.strictEqual(currentURL(), '/audience')
    assert.deepEqual(
      findAll('[data-test-group-row]').map(row => [
        row.getAttribute('data-test-group-row'),
        row.querySelector('[data-test-group-about]')!.textContent!.trim(),
        row.querySelector('[data-test-group-source]')!.textContent!.trim(),
        row.querySelector('[data-test-group-used]')!.textContent!.replace(/\s+/g, ' ').trim(),
      ]),
      [
        ['admins', '', 'In code', 'Not used'],
        ['old-crew', '', 'Not registered', '1 flag: a'],
        ['staff', 'People who work here.', 'In code', '2 flags: a b'],
      ],
    )
    assert
      .dom('[data-test-new-list]')
      .doesNotExist('only the actor lists have a button for a new one')
    assert
      .dom('#bd-audience-panel button, #bd-audience-panel input')
      .doesNotExist('groups are read-only')

    await click('[data-test-group-row="staff"] [data-test-group-used] a')
    assert.strictEqual(currentURL(), '/flags/a')
  })

  test('says that a saved audience is a segment, with a link', async function (assert) {
    await visit('/audience')
    assert.dom('[data-test-groups-empty]').exists()
    await visit('/audience?view=lists')
    assert.dom('[data-test-lists-empty]').exists()
    assert.dom('[data-test-lists-note]').includesText('An actor list is a segment')
    await click('[data-test-segments-link]')
    assert.strictEqual(currentURL(), '/segments')
  })

  test('lists the actor types, and says if the lookup works', async function (assert) {
    backend().audience.actorTypes = [{ type: 'user', label: 'A person' }, { type: 'device' }]
    await visit('/audience?view=types')
    assert.deepEqual(
      findAll('[data-test-actor-type]').map(row => row.textContent!.replace(/\s+/g, ' ').trim()),
      ['user A person Ids only', 'device Ids only'],
    )
    assert.dom('[data-test-actor-types-note]').includesText('createAdminApi')

    backend().audience.lookupActors = () => []
    await visit('/')
    await visit('/audience?view=types')
    assert.dom('[data-test-actor-type="user"]').includesText('Lookup works')
  })

  test('says so when the backend does not have the audience API', async function (assert) {
    backend().noAudience = true
    await visit('/audience')
    assert.dom('[data-test-no-audience]').includesText('does not have the audience API')
    assert.dom('[data-test-group-row]').doesNotExist()
  })

  test('lists the actor lists, with the count and the flags that use each one', async function (assert) {
    backend().groups.staff = () => false
    backend().audience.actorTypes = [{ type: 'user', label: 'A person' }]
    await backend().seedSegment('development', 'partners', PARTNERS)
    await backend().seedSegment('development', 'solo', { Any: [id('user:1')] })
    await backend().seedSegment('development', 'pro', { Equal: [{ Property: 'plan' }, 'pro'] })
    await backend().seed('development', {
      key: 'a',
      gates: { expression: { Segment: 'partners' } },
    })
    await visit('/audience?view=lists')

    assert.deepEqual(lists(), [
      ['partners', '2 actors', '1 flag: a'],
      ['solo', '1 actor', 'Not used'],
    ])
    await auditA11y(assert)

    await click('[data-test-list-row="partners"] [data-test-list-used] a')
    assert.strictEqual(currentURL(), '/flags/a')
  })

  test('starts a new actor list on the Segments page', async function (assert) {
    await visit('/audience?view=lists')
    await click('[data-test-new-list]')
    assert.strictEqual(currentURL(), '/segments?new=list')
    assert
      .dom('[data-test-segment-editor] [data-test-segment-kind] [data-test-option="list"]')
      .hasAria('pressed', 'true')
  })

  test('a viewer sees the actor lists, with no button for a new one', async function (assert) {
    backend().user = { id: 'val' }
    await backend().seedSegment('development', 'partners', PARTNERS)
    await visit('/audience?view=lists')
    assert.deepEqual(lists(), [['partners', '2 actors', 'Not used']])
    assert.dom('[data-test-new-list]').doesNotExist()
  })

  test('shows the actor lists when the backend does not have the audience API', async function (assert) {
    backend().noAudience = true
    await backend().seedSegment('development', 'partners', PARTNERS)
    await visit('/audience')
    assert.dom('[data-test-no-audience]').exists()
    assert.deepEqual(lists(), [['partners', '2 actors', 'Not used']])
    assert.dom('[data-test-new-list]').exists()
    await auditA11y(assert)
  })
})
