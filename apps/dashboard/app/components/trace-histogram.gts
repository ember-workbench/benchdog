import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { on } from '@ember/modifier'
import { htmlSafe } from '@ember/template'

import { durationText } from '../trace-model.ts'

/** The number of bins of the histogram. */
export const BINS = 20

/** The end of the axis: the longest duration, up to the next half of its power of ten. */
export function axisMax(max: number): number {
  if (max <= 0) return 1
  const unit = 10 ** Math.floor(Math.log10(max)) / 2
  return Math.ceil(max / unit) * unit
}

interface Signature {
  Args: {
    /** The durations of the traces in ms (a sample). */
    durations: number[]
    count: number
    p50: number
    p95: number
    p99: number
    /** A drag from one duration to another, in ms, at the bin edges. */
    onSelect: (minMs: number, maxMs: number) => void
  }
}

/**
 * The duration histogram of the traces list (FR-10): 20 bins from 0 to the axis end, with p50,
 * p95 and p99. A drag on it selects a duration range. The search field does the same with keys.
 */
export default class TraceHistogram extends Component<Signature> {
  @tracked dragFrom: number | null = null
  @tracked dragTo: number | null = null

  get max(): number {
    return axisMax(Math.max(0, ...this.args.durations))
  }

  get bars() {
    const counts = new Array<number>(BINS).fill(0)
    for (const d of this.args.durations) {
      counts[Math.min(BINS - 1, Math.floor((d / this.max) * BINS))]! += 1
    }
    const top = Math.max(1, ...counts)
    const binMs = this.max / BINS
    return counts.map((n, i) => ({
      style: htmlSafe(`height: ${n ? Math.max(4, (n / top) * 100) : 0}%`),
      slow: this.args.p99 > 0 && i * binMs >= this.args.p99,
    }))
  }

  get ticks() {
    return [0, this.max / 3, (2 * this.max) / 3, this.max].map(ms =>
      ms === 0 ? '0' : durationText(ms),
    )
  }

  get summary() {
    const n = this.args.count
    return `${n} ${n === 1 ? 'trace' : 'traces'} · p50 ${durationText(this.args.p50)} · p95 ${durationText(this.args.p95)} · p99 ${durationText(this.args.p99)}`
  }

  get selection() {
    if (this.dragFrom === null || this.dragTo === null) return null
    const a = Math.min(this.dragFrom, this.dragTo)
    const b = Math.max(this.dragFrom, this.dragTo)
    return htmlSafe(`left: ${a * 100}%; width: ${(b - a) * 100}%`)
  }

  #fraction(event: PointerEvent): number {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
    return Math.min(1, Math.max(0, (event.clientX - box.left) / Math.max(1, box.width)))
  }

  down = (event: PointerEvent) => {
    if (event.button !== 0) return
    this.dragFrom = this.dragTo = this.#fraction(event)
  }

  move = (event: PointerEvent) => {
    if (this.dragFrom !== null) this.dragTo = this.#fraction(event)
  }

  up = (event: PointerEvent) => {
    if (this.dragFrom === null) return
    const to = this.#fraction(event)
    const lo = Math.round(Math.min(this.dragFrom, to) * BINS)
    const hi = Math.round(Math.max(this.dragFrom, to) * BINS)
    this.dragFrom = this.dragTo = null
    if (hi > lo) this.args.onSelect((lo * this.max) / BINS, (hi * this.max) / BINS)
  }

  <template>
    <div class="bd-histogram" data-test-histogram>
      <p class="bd-histogram-head"><strong>Duration</strong> <span class="bd-muted" data-test-histogram-summary>{{this.summary}}</span></p>
      <div
        class="bd-histogram-plot"
        role="img"
        aria-label="Duration histogram: {{this.summary}}. Drag on it to set a duration range."
        data-test-histogram-plot
        {{! eslint-disable-next-line ember/template-no-pointer-down-event-binding -- a drag starts at pointerdown; the keyboard writes the duration in the search field }}
        {{on "pointerdown" this.down}}
        {{on "pointermove" this.move}}
        {{on "pointerup" this.up}}
      >
        {{#each this.bars as |b|}}
          <span class="bd-histogram-bar {{if b.slow 'bd-histogram-slow'}}" style={{b.style}}></span>
        {{/each}}
        {{#if this.selection}}<span class="bd-histogram-pick" style={{this.selection}}></span>{{/if}}
      </div>
      <div class="bd-histogram-axis" aria-hidden="true">
        {{#each this.ticks as |t|}}<span>{{t}}</span>{{/each}}
      </div>
    </div>
  </template>
}
