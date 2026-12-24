import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { click, currentURL, visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import { HERO_ORDER_SPAN, HERO_TRACE } from 'benchdog-dashboard/demo-replay'
import { auditA11y, setupBackend } from '../helpers.ts'
import { DashboardPageHarness, TracePanelHarness } from '../harnesses/observe.ts'
import { ReplaySplitHarness } from '../harnesses/split.ts'
import { ingestHeroSession, ingestOrderTrace } from '../replay-fixture.ts'

const page = () => new DashboardPageHarness(ember())
const inspector = () => page().inspector()
const player = () => page().player()
const split = () => new ReplaySplitHarness()
const panel = () => new TracePanelHarness(ember())

// Phase 31c, WI-14: the trace beside the replay (FR-18).
module('Acceptance | trace beside the replay', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('the trace panel is closed by default', async function () {
    ingestHeroSession(backend().observe)
    await visit('/replays/replay-checkout')
    await inspector().traceShown().should.be.false()
    await split().panelIds().should.eql(['player', 'inspector'])
  })

  test('"Open trace" on a row opens the trace beside the replay, at its span', async function (assert) {
    const start = ingestHeroSession(backend().observe)
    ingestOrderTrace(backend().observe, start)
    await visit('/replays/replay-checkout?tab=network')
    await inspector().openTrace('Network', 'name', '/orders')
    await split().panelIds().should.eql(['player', 'inspector', 'trace'])
    await split().handleLabels().should.eql(['Resize the inspector', 'Resize the trace'])
    await inspector().traceShown().should.be.true()
    await panel().traceId().should.equal(HERO_TRACE)
    await panel().waterfall().selected().should.equal('POST /orders')
    await page()
      .url()
      .should.match(/^\/replays\/replay-checkout/)
    await auditA11y(assert)
  })

  test('the heading "Trace" stays on one line beside a long trace id', async function (assert) {
    const start = ingestHeroSession(backend().observe)
    ingestOrderTrace(backend().observe, start)
    await visit('/replays/replay-checkout?tab=network')
    await inspector().openTrace('Network', 'name', '/orders')
    await panel().traceId().should.equal(HERO_TRACE)
    // Make the panel wider, one step at a time: at each width the heading has one line.
    const steps: string[] = []
    for (let step = 0; step < 12; step++) {
      steps.push(`${await panel().width()} px: ${await panel().headingLines()}`)
      await split().pressOnHandle(1, 'ArrowLeft')
    }
    assert.deepEqual(
      steps.filter(s => !s.endsWith(': 1')),
      [],
      `the lines of the heading at each width: ${steps.join(', ')}`,
    )
  })

  test('"Open trace" at the playhead keeps "Follow playback" on', async function () {
    const start = ingestHeroSession(backend().observe)
    ingestOrderTrace(backend().observe, start)
    await visit('/replays/replay-checkout?tab=activity&t=55.5')
    await inspector().follow().should.be.true()
    // The new panel makes the grid narrower and moves its rows: that scroll is not the user's.
    await inspector().openTrace('Activity', 'event', 'POST /orders 402')
    await panel().traceId().should.equal(HERO_TRACE)
    await inspector().follow().should.be.true()
  })

  test('the span at the playhead has a highlight, and a click on a span seeks the replay', async function () {
    const start = ingestHeroSession(backend().observe)
    ingestOrderTrace(backend().observe, start)
    await visit('/replays/replay-checkout?tab=network&t=55.5')
    await inspector().openTrace('Network', 'name', '/orders')
    await panel().waterfall().atPlayhead().should.equal('Stripe charge')
    await panel().waterfall().pick('POST /orders')
    await player().time().should.equal('00:55.1 / 01:42.0')
    await panel().waterfall().atPlayhead().should.equal('POST /orders')
  })

  test('after "Next", the rows of the new replay open their traces', async function (assert) {
    const start = ingestHeroSession(backend().observe)
    ingestOrderTrace(backend().observe, start)
    await visit('/replays/replay-product')
    await click('[data-test-next-page]')
    assert.true(currentURL().startsWith('/replays/replay-checkout'), currentURL())
    await inspector().open('Network')
    await inspector().openTrace('Network', 'name', '/orders')
    await panel().traceId().should.equal(HERO_TRACE)
  })

  test('"Open full page" opens the trace page at the selected span', async function () {
    const start = ingestHeroSession(backend().observe)
    ingestOrderTrace(backend().observe, start)
    await visit('/replays/replay-checkout?tab=network')
    await inspector().openTrace('Network', 'name', '/orders')
    await panel().openFullPage()
    await page().url().should.equal(`/traces/${HERO_TRACE}?span=${HERO_ORDER_SPAN}`)
    await page().waterfall().selected().should.equal('POST /orders')
  })

  test('"Show trace" opens the panel, and the panel stays open after a reload', async function () {
    ingestHeroSession(backend().observe)
    await visit('/replays/replay-checkout')
    await inspector().toggleTrace()
    await split().panelIds().should.eql(['player', 'inspector', 'trace'])
    await panel()
      .message()
      .should.equal(
        'No trace started before the playhead. Select a row with a trace to see it here.',
      )
    await visit('/replays')
    await visit('/replays/replay-checkout')
    await inspector().traceShown().should.be.true()
    await split().panelIds().should.eql(['player', 'inspector', 'trace'])
    await inspector().toggleTrace()
    await split().panelIds().should.eql(['player', 'inspector'])
  })
})
