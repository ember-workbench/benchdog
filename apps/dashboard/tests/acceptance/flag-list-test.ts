import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { click, visit } from '@ember/test-helpers'

import { auditA11y, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { Phone } from '../phone.ts'
import { colorOf, fill, shown, textColor } from '../looks.ts'
import { WorkspaceHarness } from '../harnesses/workspace.ts'

const page = () => new WorkspaceHarness()

/** The six flags of the design: each state that the peg can show. */
async function seedSix(backend: Backend) {
  const seed = (flag: Parameters<Backend['seed']>[1]) => backend.seed('development', flag)
  await seed({ key: 'bulk-import', gates: { expression: { Segment: 'beta' } } })
  await seed({ key: 'dark-mode', gates: { boolean: true } })
  await seed({ key: 'legacy-export', enabled: false })
  await seed({ key: 'new-checkout', gates: { percentageOfActors: 25 } })
  await seed({
    key: 'pricing-page',
    fallthrough: {
      rollout: [
        { variation: 'off', weight: 50 },
        { variation: 'on', weight: 50 },
      ],
    },
  })
  await seed({ key: 'search-v2', gates: { actors: ['user:1', 'user:7'], groups: ['staff'] } })
}

const row = (key: string) => shown(`[data-test-flag="${key}"]`)
const peg = (key: string) => row(key).querySelector<SVGSVGElement>('[data-test-peg]')!

// The polish of 2026-12-26, step 4: one Serving column, and filters that add up (findings 4 and 5).
module('Acceptance | flag list', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('the counts of the filters add up to All, and each filter shows its flags', async function (assert) {
    await seedSix(backend())
    await visit('/')
    const chips = await page().chips()
    assert.deepEqual(chips, ['[All 6]', 'Rolling out 2', 'Targeted 2', 'On 1', 'Off 1', 'Stale 0'])
    const counts = chips.slice(1, 5).map(chip => Number(/\d+$/.exec(chip)![0]))
    assert.strictEqual(
      counts.reduce((sum, n) => sum + n, 0),
      6,
    )
    const seen: string[] = []
    for (const chip of ['Rolling out 2', 'Targeted 2', 'On 1', 'Off 1']) {
      await page().chip(chip)
      seen.push(
        ...[...document.querySelectorAll<HTMLElement>('[data-test-flag]')].map(
          e => e.dataset.testFlag!,
        ),
      )
    }
    assert.strictEqual(seen.length, 6, 'no flag is in two filters')
    assert.strictEqual(new Set(seen).size, 6, 'each flag is in a filter')
    await page().chip('All 6')
    assert.dom('[data-test-flag]').exists({ count: 6 })
    const on = shown('[data-test-chip]', 'All')
    assert.strictEqual(fill(on), colorOf('var(--foreground)'), 'the filter that is on is dark')
    assert.strictEqual(textColor(on), colorOf('var(--background)'))
  })

  test('the peg is as high as the share, and an empty peg only means nobody', async function (assert) {
    await seedSix(backend())
    await visit('/')
    const height = (key: string) =>
      peg(key).querySelector<SVGGraphicsElement>('.bd-peg-up')!.getBBox().height
    assert.strictEqual(height('dark-mode'), 16)
    assert.strictEqual(height('pricing-page'), 8)
    assert.strictEqual(height('new-checkout'), 4)
    for (const key of ['bulk-import', 'search-v2']) {
      assert.strictEqual(peg(key).dataset.testPeg, 'named', `${key} does not look dead`)
      const outline = peg(key).querySelector('.bd-peg-named')!
      assert.strictEqual(getComputedStyle(outline).stroke, colorOf('var(--bd-green)'))
    }
    assert.strictEqual(peg('legacy-export').dataset.testPeg, 'off')
    assert.dom(row('legacy-export')).includesText('Nobody, killed')
    assert.dom(row('search-v2')).includesText('2 actors, staff')
    assert.dom(row('pricing-page')).includesText('50% split')
    await auditA11y(assert)
  })

  test('the inspector shows the peg in its bench, with the number', async function (assert) {
    await seedSix(backend())
    await visit('/')
    await click('[data-test-select-flag="new-checkout"]')
    const raised =
      shown('[data-test-serving-now]').querySelector<SVGGraphicsElement>('[data-test-peg-raised]')!
    assert.strictEqual(raised.getBBox().height, 26.5, 'a quarter of the 106 px of a full peg')
    assert.strictEqual(shown('[data-test-serving-lead]').textContent, '25%')
    assert.strictEqual(getComputedStyle(shown('[data-test-serving-lead]')).fontSize, '44px')
    await click('[data-test-select-flag="legacy-export"]')
    assert.dom('[data-test-peg-raised]').doesNotExist()
    assert.dom('[data-test-serving-lead]').hasText('Nobody')
    await auditA11y(assert)
  })

  test('on a phone, the key and the words start at one line, and the page of a flag shows its name', async function (assert) {
    const phone = await Phone.open('/')
    try {
      const flag = phone.shown('[data-test-flag="new-checkout"]')
      const left = (selector: string) =>
        Math.round(flag.querySelector(selector)!.getBoundingClientRect().left)
      assert.strictEqual(left('.bd-flag-key'), 16)
      assert.strictEqual(left('[data-test-peg]'), 16)
      await phone.visit('/flags/new-checkout', 'new-checkout')
      const name = phone.shown('[data-test-flag-key]')
      assert.strictEqual(name.scrollWidth, name.clientWidth, 'the name is not cut')
      const state = phone.shown('[data-test-state]').getBoundingClientRect()
      assert.true(state.top >= 56, 'the state is on the next line')
      assert.strictEqual(Math.round(state.left), 16)
    } finally {
      phone.close()
    }
  })
})
