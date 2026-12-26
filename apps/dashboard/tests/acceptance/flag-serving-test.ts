import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { click, fillIn, findAll, select, triggerKeyEvent, visit } from '@ember/test-helpers'
import type { Flag } from '@benchdog-ts/core'

import { auditA11y, chooseServing, field, servingChoice, setupBackend } from '../helpers.ts'
import { Phone } from '../phone.ts'

const words = () =>
  (document.querySelector<HTMLElement>('[data-test-serving-words]')?.innerText ?? '').trim()

const save = async (reason: string) => {
  await fillIn(field('reason'), reason)
  await click('[data-test-fw-submit]')
}

// The polish of 2026-12-26, step 3: one control for who gets a flag (finding 3).
module('Acceptance | flag serving', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)
  const flag = async (env = 'development') => (await backend().store.load(env)).flags.a
  const log = (env = 'development') => backend().store.auditLog(env)

  test('one control sets who gets the flag: no switch and no kill button', async function (assert) {
    await backend().seed('development', { key: 'a', gates: { percentageOfActors: 25 } })
    await visit('/flags/a')
    assert.deepEqual(
      findAll('[data-test-serving] button').map(b => b.textContent?.trim()),
      ['Off', 'Targeted', 'Everyone'],
    )
    assert.strictEqual(servingChoice(), 'targeted', 'a flag at 25% is not "on"')
    assert.strictEqual(words(), '25% of all actors get it, plus any actor, group or rule you add.')
    const shown = [...document.querySelectorAll<HTMLElement>('main :is(button, [role="switch"])')]
      .filter(e => e.checkVisibility())
      .map(e => (e.getAttribute('aria-label') ?? e.textContent ?? '').trim())
    assert.deepEqual(
      shown.filter(name => /^(on|off|enabled|everyone|on for everyone|kill switch)$/i.test(name)),
      ['Off', 'Everyone'],
      'only the control has these names',
    )
    assert.strictEqual(document.querySelectorAll('main [role="switch"]').length, 0)
    await auditA11y(assert)
  })

  test('Off asks for the reason, and then the flag is off with a kill in the audit log', async function (assert) {
    await backend().seed('development', { key: 'a', gates: { boolean: true } })
    await visit('/flags/a')
    assert.strictEqual(servingChoice(), 'everyone')
    await chooseServing('off')
    assert.strictEqual(
      words(),
      'Nobody gets it. Benchdog asks for a reason and writes it to the audit log.',
    )
    await auditA11y(assert)
    await click('[data-test-turn-off-now]')
    assert.dom('[data-test-off-error]').includesText('Say why')
    assert.deepEqual(await flag(), { key: 'a', gates: { boolean: true } }, 'nothing is off yet')

    await fillIn('[data-test-off-reason]', 'Incident 42')
    await triggerKeyEvent('[data-test-off-reason]', 'keydown', 'Enter')
    assert.strictEqual(servingChoice(), 'off')
    assert.dom('[data-test-serving-off]').doesNotExist()
    assert.dom('[data-test-notice]').hasText('The flag is off for everyone in this environment.')
    assert.deepEqual(await flag(), { key: 'a', enabled: false, gates: { boolean: true } })
    const entry = (await log()).at(-1)!
    assert.strictEqual(entry.action, 'flag.kill')
    assert.strictEqual(entry.reason, 'Incident 42')
  })

  test('Cancel goes back to the choice before Off', async function (assert) {
    await backend().seed('development', { key: 'a', gates: { boolean: true } })
    await visit('/flags/a')
    await chooseServing('off')
    await click('[data-test-off-cancel]')
    assert.strictEqual(servingChoice(), 'everyone')
    assert.dom('[data-test-changes]').hasText('No changes')
    assert.strictEqual((await log()).length, 1)
  })

  test('Targeted and Everyone turn the flag on again, with the save of the form', async function (assert) {
    await backend().seed('development', { key: 'a', enabled: false, gates: { actors: ['user:1'] } })
    await visit('/flags/a')
    assert.strictEqual(servingChoice(), 'off')
    await chooseServing('everyone')
    assert.true(words().startsWith('All actors get it. The audience below does not apply.'))
    assert.dom('[data-test-serving-draft]').hasText('Not saved yet.')
    assert.dom('[data-test-changes]').hasText('1 change not saved')
    await save('Ship it')
    assert.deepEqual(await flag(), { key: 'a', gates: { actors: ['user:1'], boolean: true } })
    assert.dom('[data-test-serving-draft]').doesNotExist()

    await chooseServing('targeted')
    assert.true(words().startsWith('Only 1 actor can get it.'))
    await save('Back to the test group')
    assert.deepEqual(await flag(), { key: 'a', gates: { actors: ['user:1'] } })
  })

  test('says each state of the API in words', async function (assert) {
    const states: [Partial<Flag>, string][] = [
      [{}, 'Nobody gets it yet. Add an actor, a group, a rule or a share.'],
      [
        { gates: { actors: ['user:1', 'user:2'], groups: ['staff'] } },
        'Only 2 actors and staff can get it.',
      ],
      [
        { gates: { percentageOfTime: 5 } },
        '5% of all checks get it, plus any actor, group or rule you add.',
      ],
      [
        { enabled: false },
        'Nobody gets it. The audience below stays for the next time that the flag is on.',
      ],
    ]
    for (const [i, [state]] of states.entries())
      await backend().seed('development', { key: `s${i}`, ...state })
    for (const [i, [, text]] of states.entries()) {
      await visit(`/flags/s${i}`)
      assert.strictEqual(words(), text)
    }
  })

  test('in a protected environment, Off can wait for a second person or be the kill switch', async function (assert) {
    backend().user = { id: 'eve' }
    await backend().seed('regulated', { key: 'a', gates: { boolean: true } })
    await visit('/')
    await select('[data-test-environment]', 'regulated')
    await visit('/flags/a')
    await chooseServing('off')
    await fillIn('[data-test-off-reason]', 'For the audit')
    await click('[data-test-ask-off]')
    assert.dom('[data-test-notice]').includesText('Sent for approval')
    assert.deepEqual(await flag('regulated'), { key: 'a', gates: { boolean: true } }, 'it waits')
    const [request] = await backend().approvals.list('regulated', 'pending')
    assert.strictEqual(request?.reason, 'For the audit')

    await chooseServing('off')
    await fillIn('[data-test-off-reason]', 'Incident 42')
    await click('[data-test-turn-off-now]')
    assert.strictEqual((await flag('regulated'))?.enabled, false, 'the kill switch never waits')
  })

  test('on a phone, each choice is 44 px high and the page fits', async function (assert) {
    const phone = await Phone.open('/flags/new-checkout')
    try {
      const buttons = phone.boxes('[data-test-serving] button')
      assert.deepEqual(
        buttons.map(b => b.name),
        ['Off', 'Targeted', 'Everyone'],
      )
      for (const { name, box } of buttons) assert.true(box.height >= 44, `${name}: ${box.height}`)
      assert.strictEqual(new Set(buttons.map(b => Math.round(b.box.width))).size, 1, 'equal parts')
      const control = phone.shown('[data-test-serving]').getBoundingClientRect()
      const text = phone.shown('[data-test-serving-words]').getBoundingClientRect()
      assert.true(control.width > 300, `the control fills the card: ${control.width}`)
      assert.true(text.top >= control.bottom, 'the words are under the control')
      assert.true(text.width > 300, `the words fill the card: ${text.width}`)
      assert.deepEqual(phone.problems(), [])
    } finally {
      phone.close()
    }
  })
})
