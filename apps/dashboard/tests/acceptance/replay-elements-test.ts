import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { click, visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import { auditA11y, setupBackend } from '../helpers.ts'
import { DashboardPageHarness } from '../harnesses/observe.ts'
import { ingestHeroSession } from '../replay-fixture.ts'

const page = () => new DashboardPageHarness(ember())
const inspector = () => page().inspector()
const player = () => page().player()

// Phase 31c, WI-7: the Elements tab of the Replay Inspector PRD (FR-10).
module('Acceptance | replay elements', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('picks the Place order button, and shows its selector, its mask and its clicks', async function (assert) {
    ingestHeroSession(backend().observe)
    await backend().observeConfig.write(
      'development',
      { kind: 'rules', rules: { unmask: ['[data-test-place-order]'] } },
      { actor: { id: 'alice' }, source: 'dashboard', reason: 'test' },
    )
    await visit('/replays/replay-checkout?t=58.2&tab=elements')
    await player().ready().should.be.true()
    await inspector().pick('[data-test-place-order]')
    await inspector().pairs('element').should.include('Element: <button data-test-place-order>')
    await inspector().pairs('element').should.include('Harnessed selector: [data-test-place-order]')
    await inspector()
      .pairs('element')
      .should.include('Text: Shown (on the unmask list: [data-test-place-order])')
    await inspector().pairs('element').should.include('Clicks in replay: 6 (5 in the rage click)')
    await auditA11y(assert)
  })

  test('another tab ends the pick mode', async function (assert) {
    ingestHeroSession(backend().observe)
    await visit('/replays/replay-checkout?t=50&tab=elements')
    await player().ready().should.be.true()
    await click('[data-test-pick]')
    const frame = document.querySelector<HTMLIFrameElement>('[data-test-replay-frame]')!
    assert.strictEqual(frame.style.pointerEvents, 'auto')
    await inspector().open('Console')
    assert.strictEqual(frame.style.pointerEvents, 'none')
  })

  test('reads the tree at a pause, and outlines the element of a hovered node', async function () {
    ingestHeroSession(backend().observe)
    await visit('/replays/replay-checkout?t=50&tab=elements')
    await player().ready().should.be.true()
    await inspector().treeNodes().should.include('<main>')
    await inspector().selectNode('<main>')
    await inspector().treeNodes().should.include('<div role="alert" data-test-error hidden>')
    await player().pressOnTimeline('ArrowRight')
    await player().pressOnTimeline('ArrowRight')
    const message = 'Your card was declined. Try again.'.replace(/\S/g, '*')
    await inspector().treeNodes().should.include(`<div role="alert" data-test-error>${message}`)
    await inspector().hoverNode('<h1>********').should.equal('h1')
    await inspector()
      .pairs('element')
      .should.include('Text: Masked (all text is masked by default)')
  })
})
