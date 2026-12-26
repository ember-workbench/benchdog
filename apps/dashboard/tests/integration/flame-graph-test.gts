import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { click, render, settled } from '@ember/test-helpers'
import { tracked } from '@glimmer/tracking'
import { ember } from '@harnessed-ts/ember'
import type { SpanRecord } from '@benchdog-ts/core'

import FlameGraph from 'benchdog-dashboard/components/flame-graph'
import TraceWaterfall from 'benchdog-dashboard/components/trace-waterfall'
import { TraceModel } from 'benchdog-dashboard/trace-model'

import { auditA11y } from '../helpers.ts'
import { FlameGraphHarness } from '../harnesses/trace.ts'

const flame = () => new FlameGraphHarness(ember())
const START = Date.parse('2026-12-05T19:40:47.112Z')

const span = (id: string, parent: string, atMs: number, ms: number, service = 'shop-api'): SpanRecord => ({
  timestamp: new Date(START + atMs).toISOString(),
  traceId: 't',
  spanId: id,
  parentSpanId: parent,
  name: `span ${id}`,
  kind: 'Internal',
  serviceName: service,
  durationNs: Math.round(ms * 1e6),
  statusCode: 'Unset',
  statusMessage: '',
  attributes: {},
  resource: {},
})

/** A trace of `count` spans: a root and a tree with 4 children for each span. */
function bigTrace(count: number): SpanRecord[] {
  const spans = [span('0', '', 0, 2000)]
  for (let i = 1; i < count; i++) {
    const parent = Math.floor((i - 1) / 4)
    const p = spans[parent]!
    const pStart = Date.parse(p.timestamp) - START
    const slot = (p.durationNs / 1e6) / 4
    const at = pStart + slot * ((i - 1) % 4)
    spans.push(span(String(i), String(parent), at, slot * 0.9, `svc-${i % 6}`))
  }
  return spans
}

class State {
  @tracked selected = ''
  @tracked from = 0
  @tracked to = 0
}

// Phase 31d, WI-9: the flame graph merges the bars under 1 pixel, and renders 2,000 spans fast.
module('Integration | flame graph', function (hooks) {
  setupRenderingTest(hooks)

  test('spans shorter than 1 pixel next to each other show as one grey bar that zooms in (FR-2)', async function (assert) {
    const spans = [span('r', '', 0, 1000)]
    for (let i = 0; i < 50; i++) spans.push(span(`c${i}`, 'r', 500 + i * 0.01, 0.01))
    const trace = new TraceModel(spans)
    const state = new State()
    const zoom = (from: number, to: number) => {
      state.from = from
      state.to = to
    }
    const select = () => {}
    await render(<template>
      <div style="width: 800px"><FlameGraph @trace={{trace}} @selected={{state.selected}} @onSelect={{select}} @from={{state.from}} @to={{state.to}} @onZoom={{zoom}} @dimmed={{null}} @critical={{false}} /></div>
    </template>)
    await flame().bars().should.eql(['1 span r 0-1000', '2 50 small spans'])
    await click('[data-merged]')
    assert.true(state.to - state.from < 10, `zoomed to ${state.from}-${state.to}`)
    await flame().bars().should.have.length(51)
    await auditA11y(assert)
  })

  test('one bar has the tab stop when the zoom hides the focused bar', async function (assert) {
    const trace = new TraceModel([span('r', '', 0, 1000), span('a', 'r', 0, 100), span('b', 'r', 600, 100)])
    const state = new State()
    const zoom = () => {}
    const select = (id: string) => (state.selected = id)
    await render(<template>
      <div style="width: 800px"><FlameGraph @trace={{trace}} @selected={{state.selected}} @onSelect={{select}} @from={{state.from}} @to={{state.to}} @onZoom={{zoom}} @dimmed={{null}} @critical={{false}} /></div>
    </template>)
    await click('[data-id="a"]')
    assert.dom('.bd-fb[tabindex="0"]').hasAttribute('data-id', 'a')
    state.from = 500
    state.to = 1000
    await settled()
    assert.dom('[data-id="a"]').doesNotExist()
    assert.dom('.bd-fb[tabindex="0"]').exists({ count: 1 }).hasAttribute('data-id', 'r')
  })

  test('the flame graph of a 2,000-span trace renders in 300 ms or less at p95 of 10 runs (NFR-1)', async function (assert) {
    const trace = new TraceModel(bigTrace(2000))
    const select = () => {}
    const zoom = () => {}
    class Shown {
      @tracked on = false
    }
    const shown = new Shown()
    await render(<template>
      <div style="width: 1000px">
        {{#if shown.on}}
          <FlameGraph @trace={{trace}} @selected="" @onSelect={{select}} @from={{0}} @to={{0}} @onZoom={{zoom}} @dimmed={{null}} @critical={{false}} />
        {{/if}}
      </div>
    </template>)
    const times: number[] = []
    for (let run = 0; run < 10; run++) {
      const t0 = performance.now()
      shown.on = true
      await settled()
      times.push(performance.now() - t0)
      shown.on = false
      await settled()
    }
    times.sort((a, b) => a - b)
    const p95 = times[9]!
    assert.true(p95 <= 300, `p95 ${p95.toFixed(0)} ms (runs: ${times.map(t => t.toFixed(0)).join(', ')})`)
  })

  test('the waterfall of more than 200 spans puts only the rows in view in the DOM (NFR-1)', async function (assert) {
    const spans = bigTrace(500)
    await render(<template><div style="height: 600px"><TraceWaterfall @spans={{spans}} @controls={{true}} /></div></template>)
    const rows = document.querySelectorAll('.bd-waterfall-row').length
    assert.true(rows > 10 && rows < 100, `${rows} rows in the DOM`)
    await auditA11y(assert)
  })
})
