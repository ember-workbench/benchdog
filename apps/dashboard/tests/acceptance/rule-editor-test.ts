import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import {
  click,
  fillIn,
  find,
  select,
  triggerEvent,
  triggerKeyEvent,
  visit,
} from '@ember/test-helpers'
import type { Flag } from '@benchdog-ts/core'

import { field, setupBackend } from '../helpers.ts'

const GATE = '[data-test-expression-gate]'
const rule = (i: number) => `[data-test-rule="${i}"]`
/** A control in the node at `path` (`root`, `root.0`, `root.1.0`) of an editor. */
const at = (scope: string, path: string, control: string) =>
  `${scope} [data-test-node="${path}"] ${control}`
/** Opens the "Add" menu of the group at `path`, then picks a kind of row. */
const add = async (scope: string, path: string, kind: string) => {
  const menu = `${scope} [data-test-actions="${path}"]`
  await triggerEvent(`${menu} [data-test-add]`, 'pointerdown', { button: 0 })
  await click(`${menu} [data-test-add-kind="${kind}"]`)
}
const match = (op: 'All' | 'Any') => `[data-test-match] [data-test-option="${op}"]`
const mode = (m: 'builder' | 'json') => `[data-test-mode] [data-test-option="${m}"]`

const THEME: Flag = {
  key: 'theme',
  type: 'string',
  variations: [
    { key: 'light', value: 'light' },
    { key: 'dark', value: 'dark' },
  ],
  offVariation: 'light',
  onVariation: 'dark',
}

module('Acceptance | rule editor', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('saves the id of a rule with no space around it', async function (assert) {
    await backend().seed('development', THEME)
    await visit('/flags/theme')
    await click('[data-test-add-rule]')
    await fillIn(at(rule(0), 'root.0', '[data-test-property]'), 'plan')
    await fillIn(at(rule(0), 'root.0', '[data-test-value]'), 'pro')
    await fillIn(`${rule(0)} [data-test-rule-id]`, ' pro ')
    await fillIn('[data-test-targeting-reason]', 'Dark for pro')
    await click('[data-test-save-targeting]')
    assert.dom('[data-test-notice]').hasText('Saved.')
    const flag = (await backend().store.load('development')).flags.theme!
    assert.deepEqual(
      flag.rules!.map(r => r.id),
      ['pro'],
    )
  })

  test('builds a rule with a nested group, and saves it with an audit entry', async function (assert) {
    await backend().seed('development', THEME)
    await visit('/flags/theme')
    await click('[data-test-add-rule]')

    assert.dom(`${rule(0)} [data-test-rule-id]`).hasValue('rule-1')
    await fillIn(at(rule(0), 'root.0', '[data-test-property]'), 'plan')
    await fillIn(at(rule(0), 'root.0', '[data-test-value]'), 'pro')

    await add(rule(0), 'root', 'group')
    await click(at(rule(0), 'root.1', match('Any')))
    await fillIn(at(rule(0), 'root.1.0', '[data-test-property]'), 'seats')
    await select(at(rule(0), 'root.1.0', '[data-test-operator]'), 'GreaterThan')
    await select(at(rule(0), 'root.1.0', '[data-test-value-type]'), 'number')
    await fillIn(at(rule(0), 'root.1.0', '[data-test-value]'), '5')
    await add(rule(0), 'root.1', 'segment')
    await add(rule(0), 'root', 'percentage')
    await fillIn(at(rule(0), 'root.2', '[data-test-percentage-value]'), '30')
    await select(`${rule(0)} [data-test-serve]`, 'dark')

    // The segment has no name yet.
    await fillIn('[data-test-targeting-reason]', 'Dark for big pro teams')
    await click('[data-test-save-targeting]')
    assert.dom('[data-test-problems]').includesText('Pick a segment.')
    assert.strictEqual((await backend().store.auditLog('development')).length, 1)

    await click(at(rule(0), 'root.1.1', '[data-test-remove]'))
    await click('[data-test-save-targeting]')

    assert.dom('[data-test-notice]').hasText('Saved.')
    const saved = (await backend().store.load('development')).flags.theme!
    assert.deepEqual(saved.rules, [
      {
        id: 'rule-1',
        expression: {
          All: [
            { Equal: [{ Property: 'plan' }, 'pro'] },
            { Any: [{ GreaterThan: [{ Property: 'seats' }, 5] }] },
            { PercentageOfActors: [{ Property: 'flipper_id' }, 30] },
          ],
        },
        serve: { variation: 'dark' },
      },
    ])
    assert.strictEqual(saved.variations?.length, 2, 'it keeps the other fields')
    const entry = (await backend().store.auditLog('development')).at(-1)!
    assert.deepEqual(
      [entry.action, entry.source, entry.reason],
      ['flag.update', 'dashboard', 'Dark for big pro teams'],
    )
  })

  test('edits the expression gate, and keeps the other gates', async function (assert) {
    await backend().seed('development', {
      key: 'a',
      gates: { actors: ['user:1'], expression: { Equal: [{ Property: 'plan' }, 'pro'] } },
    })
    await visit('/flags/a')
    assert.dom(at(GATE, 'root', '[data-test-value]')).hasValue('pro')

    await fillIn(at(GATE, 'root', '[data-test-value]'), 'team')
    await add(GATE, 'top', 'condition')
    await fillIn(at(GATE, 'root.1', '[data-test-property]'), 'seats')
    await select(at(GATE, 'root.1', '[data-test-operator]'), 'GreaterThanOrEqualTo')
    await select(at(GATE, 'root.1', '[data-test-value-type]'), 'number')
    await fillIn(at(GATE, 'root.1', '[data-test-value]'), '3')
    await fillIn('[data-test-targeting-reason]', 'Teams of 3')
    await click('[data-test-save-targeting]')

    assert.dom('[data-test-notice]').hasText('Saved.')
    assert.deepEqual((await backend().store.load('development')).flags.a!.gates, {
      actors: ['user:1'],
      expression: {
        All: [
          { Equal: [{ Property: 'plan' }, 'team'] },
          { GreaterThanOrEqualTo: [{ Property: 'seats' }, 3] },
        ],
      },
    })
    assert.dom('[data-test-state]').includesText('expression')
  })

  test('adds an expression gate to a flag that has none, and removes it', async function (assert) {
    await backend().seed('development', { key: 'a' })
    await backend().seedSegment('development', 'beta', { Equal: [{ Property: 'beta' }, true] })
    await visit('/flags/a')
    await click(`${GATE} [data-test-start]`)
    await click(at(GATE, 'root.0', '[data-test-remove]'))
    await add(GATE, 'root', 'segment')
    await select(at(GATE, 'root.0', '[data-test-segment-name]'), 'beta')
    await fillIn('[data-test-targeting-reason]', 'Beta only')
    await click('[data-test-save-targeting]')
    assert.deepEqual((await backend().store.load('development')).flags.a!.gates, {
      expression: { All: [{ Segment: 'beta' }] },
    })

    await click(at(GATE, 'root', '[data-test-remove]'))
    await fillIn('[data-test-targeting-reason]', 'Everyone again')
    await click('[data-test-save-targeting]')
    assert.notOk('gates' in (await backend().store.load('development')).flags.a!)
  })

  test('keeps an expression that the editor cannot show, as JSON', async function (assert) {
    const odd = { Equal: [{ Number: { Property: 'seats' } }, 10] }
    await backend().seed('development', {
      ...THEME,
      gates: { expression: odd },
      rules: [
        {
          id: 'mixed',
          expression: { All: [{ Equal: [{ Property: 'plan' }, 'pro'] }, 0] },
          serve: { variation: 'dark' },
        },
      ],
    })
    await visit('/flags/theme')
    assert.dom(at(GATE, 'root', '[data-test-raw]')).exists()
    await click(`${rule(0)} [data-test-edit-rule]`)
    assert.dom(at(rule(0), 'root.0', '[data-test-property]')).hasValue('plan')
    assert.dom(at(rule(0), 'root.1', '[data-test-raw]')).hasValue('0')

    await select(`${rule(0)} [data-test-serve]`, 'light')
    await fillIn('[data-test-targeting-reason]', 'Light for pro')
    await click('[data-test-save-targeting]')

    const saved = (await backend().store.load('development')).flags.theme!
    assert.deepEqual(saved.gates, { expression: odd })
    assert.deepEqual(saved.rules, [
      {
        id: 'mixed',
        expression: { All: [{ Equal: [{ Property: 'plan' }, 'pro'] }, 0] },
        serve: { variation: 'light' },
      },
    ])
  })

  test('switches an expression to JSON and back', async function (assert) {
    await backend().seed('development', {
      key: 'a',
      gates: { expression: { Equal: [{ Property: 'plan' }, 'pro'] } },
    })
    await visit('/flags/a')
    await click(`${GATE} ${mode('json')}`)
    assert.dom(`${GATE} ${mode('json')}`).hasAria('pressed', 'true')
    assert.deepEqual(JSON.parse((find(`${GATE} [data-test-raw]`) as HTMLTextAreaElement).value), {
      Equal: [{ Property: 'plan' }, 'pro'],
    })

    await fillIn(`${GATE} [data-test-raw]`, '{"Equal": [')
    assert.dom(`${GATE} [data-test-raw-error]`).hasText('The JSON is not valid.')
    await fillIn(`${GATE} [data-test-raw]`, '{"Like": ["a"]}')
    assert.dom(`${GATE} [data-test-raw-error]`).hasText('Unknown function "Like".')
    await click(`${GATE} ${mode('builder')}`)
    assert.dom(`${GATE} [data-test-json-message]`).includesText('Fix the JSON')

    await fillIn(`${GATE} [data-test-raw]`, '{"Boolean": {"Property": "beta"}}')
    await click(`${GATE} ${mode('builder')}`)
    assert.dom(`${GATE} [data-test-json-message]`).includesText('cannot show')
    assert.dom(`${GATE} [data-test-raw]`).exists()

    await fillIn(`${GATE} [data-test-raw]`, '{"Any": [{"Segment": "beta"}]}')
    await click(`${GATE} ${mode('builder')}`)
    assert.dom(`${GATE} [data-test-raw]`).doesNotExist()
    assert.dom(at(GATE, 'root', match('Any'))).hasAria('pressed', 'true')
    assert.dom(at(GATE, 'root', match('All'))).hasAria('pressed', 'false')
  })

  test('refuses an empty group before it calls the API', async function (assert) {
    await backend().seed('development', THEME)
    await visit('/flags/theme')
    await click('[data-test-add-rule]')
    await click(at(rule(0), 'root.0', '[data-test-remove]'))
    await fillIn('[data-test-targeting-reason]', 'Empty')
    await click('[data-test-save-targeting]')
    assert.dom('[data-test-problems]').includesText('A group needs at least one condition.')
    assert.strictEqual((await backend().store.auditLog('development')).length, 1)
  })

  test('needs a reason, a property and a number', async function (assert) {
    await backend().seed('development', THEME)
    await visit('/flags/theme')
    await click('[data-test-add-rule]')
    await select(at(rule(0), 'root.0', '[data-test-value-type]'), 'number')
    await fillIn(at(rule(0), 'root.0', '[data-test-value]'), 'many')
    await click('[data-test-save-targeting]')
    assert.dom('[data-test-problems]').includesText('Each condition needs a property name.')
    assert.dom('[data-test-problems]').includesText('"many" is not a number.')
    assert.dom('[data-test-problems]').includesText('Say why')
    assert.strictEqual((await backend().store.auditLog('development')).length, 1)
  })

  test('reorders and removes rules, and keeps a rollout serve', async function (assert) {
    const r = (id: string) => ({
      id,
      expression: { Equal: [{ Property: 'plan' }, id] },
      serve: { variation: 'dark' },
    })
    const rollout = {
      ...r('r3'),
      serve: {
        rollout: [
          { variation: 'light', weight: 50 },
          { variation: 'dark', weight: 50 },
        ],
      },
    }
    await backend().seed('development', { ...THEME, rules: [r('r1'), r('r2'), rollout] })
    await visit('/flags/theme')
    assert.dom(`${rule(2)} [data-test-rollout]`).includesText('50')

    await click(`${rule(1)} [data-test-move-up]`)
    assert.dom(`${rule(0)} [data-test-rule-name]`).hasText('r2')
    await click(`${rule(1)} [data-test-remove-rule]`)
    await fillIn('[data-test-targeting-reason]', 'r2 first')
    await click('[data-test-save-targeting]')
    assert.deepEqual((await backend().store.load('development')).flags.theme!.rules, [
      r('r2'),
      rollout,
    ])

    await click(`${rule(0)} [data-test-remove-rule]`)
    await click(`${rule(0)} [data-test-remove-rule]`)
    await fillIn('[data-test-targeting-reason]', 'No rules')
    await click('[data-test-save-targeting]')
    assert.notOk('rules' in (await backend().store.load('development')).flags.theme!)
  })

  test('refuses two rules with the same id', async function (assert) {
    await backend().seed('development', THEME)
    await visit('/flags/theme')
    await click('[data-test-add-rule]')
    await click('[data-test-add-rule]')
    assert.dom(`${rule(1)} [data-test-rule-id]`).hasValue('rule-2')
    await fillIn(`${rule(1)} [data-test-rule-id]`, 'rule-1')
    await fillIn(at(rule(0), 'root.0', '[data-test-property]'), 'a')
    await fillIn(at(rule(1), 'root.0', '[data-test-property]'), 'b')
    await fillIn('[data-test-targeting-reason]', 'Two')
    await click('[data-test-save-targeting]')
    assert.dom('[data-test-problems]').includesText('Each rule needs its own id.')
  })

  test('a viewer sees the rules but cannot change them', async function (assert) {
    backend().user = { id: 'val' }
    await backend().seed('development', {
      ...THEME,
      gates: { expression: { Equal: [{ Property: 'plan' }, 'pro'] } },
      rules: [
        {
          id: 'r',
          expression: { Equal: [{ Property: 'plan' }, 'x'] },
          serve: { variation: 'dark' },
        },
      ],
    })
    await visit('/flags/theme')
    assert.dom(`${rule(0)} [data-test-edit-rule]`).hasText('Details')
    await click(`${rule(0)} [data-test-edit-rule]`)
    assert.dom(at(GATE, 'root', '[data-test-property]')).matchesSelector(':disabled')
    assert.dom(at(rule(0), 'root', '[data-test-property]')).matchesSelector(':disabled')
    assert.dom(`${rule(0)} [data-test-serve]`).matchesSelector(':disabled')
    assert.dom('[data-test-add-rule]').doesNotExist()
    assert.dom('[data-test-save-targeting]').doesNotExist()
    assert.dom('[data-test-remove]').doesNotExist()
    assert.dom(field('reason')).doesNotExist('a viewer has no save bar')
  })

  test('says the expression in words, and shows each rule as a compact row', async function (assert) {
    await backend().seed('development', {
      ...THEME,
      gates: {
        expression: { All: [{ Equal: [{ Property: 'plan' }, 'pro'] }, { Segment: 'beta' }] },
      },
      rules: [
        {
          id: 'pro-ramp',
          expression: {
            All: [
              { Equal: [{ Property: 'plan' }, 'pro'] },
              { PercentageOfActors: [{ Property: 'flipper_id' }, 25] },
            ],
          },
          serve: { variation: 'dark' },
        },
        { id: 'holdout', expression: { Segment: 'beta' }, serve: { variation: 'light' } },
      ],
    })
    await visit('/flags/theme')

    assert
      .dom(`${GATE} [data-test-words]`)
      .hasText('In words: plan is pro, and the actor is in beta.')
    await fillIn(at(GATE, 'root.0', '[data-test-value]'), 'team')
    assert.dom(`${GATE} [data-test-words]`).includesText('plan is team')

    assert.dom(`${rule(0)} [data-test-rule-name]`).hasText('pro-ramp')
    assert.dom(`${rule(0)} [data-test-rule-words]`).hasText('plan is pro, for 25% of actors.')
    assert.dom(`${rule(0)} [data-test-rule-serves]`).hasText('dark')
    assert.dom(`${rule(1)} [data-test-rule-serves]`).hasAttribute('data-tone', 'off')
    assert.dom('[data-test-rule-default]').hasText('If no rule matches, the flag serves light')

    assert.dom(`${rule(0)} [data-test-rule-id]`).doesNotExist('the editor of a rule starts closed')
    await click(`${rule(0)} [data-test-edit-rule]`)
    assert.dom(`${rule(0)} [data-test-edit-rule]`).hasAria('expanded', 'true')
    await fillIn(`${rule(0)} [data-test-rule-id]`, 'pro-quarter')
    assert.dom(`${rule(0)} [data-test-rule-name]`).hasText('pro-quarter')
    await click(`${rule(0)} [data-test-edit-rule]`)
    assert.dom(`${rule(0)} [data-test-rule-id]`).doesNotExist()
  })

  test('each kind of row has the same columns, and the menu works from the keyboard', async function (assert) {
    await backend().seed('development', { key: 'a' })
    await visit('/flags/a')
    await click(`${GATE} [data-test-start]`)
    const trigger = `${GATE} [data-test-actions="root"] [data-test-add]`
    assert.dom(trigger).hasAria('haspopup', 'menu')

    for (const kind of ['segment', 'percentage', 'time']) {
      await triggerKeyEvent(trigger, 'keydown', 'Enter')
      assert.dom(trigger).hasAria('expanded', 'true')
      const item = `${GATE} [data-test-add-kind="${kind}"]`
      assert.dom(item).hasAttribute('role', 'menuitem')
      await triggerKeyEvent(item, 'keydown', 'Enter')
      assert.dom(trigger).hasAria('expanded', 'false')
    }
    assert.deepEqual(
      ['root.0', 'root.1', 'root.2', 'root.3'].map(
        path => find(`${GATE} [data-test-node="${path}"] .bd-expr-join`)!.textContent,
      ),
      ['Where', 'And', 'And', 'And'],
    )
    await click(at(GATE, 'root', match('Any')))
    assert.dom(at(GATE, 'root.1', '.bd-expr-join')).hasText('Or')
    assert.dom(at(GATE, 'root.3', '[data-test-time]')).exists({ count: 1 }, 'the time is one field')
    assert.dom(at(GATE, 'root.3', '[data-test-remove]')).hasAria('label', 'Remove the condition')
  })
})
