import type { TOC } from '@ember/component/template-only'
import { htmlSafe } from '@ember/template'

/** One hour of the chart: its start in Unix seconds, its count, and its errors (a part of it). */
export interface HourBar {
  bucket: number
  count: number
  errors?: number
}

/** A change in the range: a marker at its hour. */
export interface HourMarker {
  at: string
  label: string
}

const HOUR_S = 3600

/**
 * The last `hours` whole hours to the end of this hour: `to` is the top of the next hour, so the
 * range has `hours` buckets and the newest one holds now. `start` is `from` in Unix seconds.
 */
export function hourWindow(hours: number, now = Date.now()) {
  const to = (Math.floor(now / 1000 / HOUR_S) + 1) * HOUR_S
  const start = to - hours * HOUR_S
  return {
    from: new Date(start * 1000).toISOString(),
    to: new Date(to * 1000).toISOString(),
    start,
  }
}

/** One bar for each hour from `from` (Unix seconds), with 0 for an hour with no bucket. */
const barsOf = (hours: readonly HourBar[], from: number, count: number) => {
  const byBucket = new Map(hours.map(h => [h.bucket, h]))
  const all = Array.from({ length: count }, (_, i) => {
    const hour = byBucket.get(from + i * HOUR_S)
    return { count: hour?.count ?? 0, errors: hour?.errors ?? 0 }
  })
  const max = Math.max(1, ...all.map(b => b.count))
  return all.map(b => ({
    ...b,
    style: htmlSafe(`height: ${(b.count / max) * 100}%`),
    errorStyle: htmlSafe(`height: ${b.count ? (b.errors / b.count) * 100 : 0}%`),
  }))
}

/** The markers in the range, each at the middle of its hour. */
const markersOf = (markers: readonly HourMarker[] | undefined, from: number, count: number) =>
  (markers ?? [])
    .map(m => ({ label: m.label, index: Math.floor((Date.parse(m.at) / 1000 - from) / HOUR_S) }))
    .filter(m => m.index >= 0 && m.index < count)
    .map(m => ({
      ...m,
      style: htmlSafe(`left: ${((m.index + 0.5) / count) * 100}%`),
      // A marker in the right half has its label on the left of the line, so the label stays in the chart.
      side: m.index >= count / 2 ? 'end' : 'start',
    }))

/**
 * A chart of hour buckets (the console API data PRD, FR-2 and FR-4): one bar for each hour from
 * `@from`, the error part of a bar in red, and a dashed marker for each change in the range. An
 * hour with no bucket is a bar of 0: the API gives no bucket for an hour with no record.
 *
 *   <HourBars @name="exposures" @label="Exposures by hour" @hours={{hours}} @from={{from}} @count={{24}} />
 */
const HourBars: TOC<{
  Element: HTMLElement
  Args: {
    /** The value of `data-test-hour-bars`. */
    name: string
    label: string
    hours: readonly HourBar[]
    /** The start of the first hour, in Unix seconds. */
    from: number
    count: number
    markers?: readonly HourMarker[]
  }
}> = <template>
  <div class="bd-hour-bars" role="img" aria-label={{@label}} data-test-hour-bars={{@name}} ...attributes>
    <div class="bd-hour-bars-plot">
      {{#each (barsOf @hours @from @count) as |b|}}
        <span class="bd-hour-bar" style={{b.style}} data-test-hour-bar data-count={{b.count}} data-errors={{b.errors}}>
          <span class="bd-hour-bar-error" style={{b.errorStyle}}></span>
        </span>
      {{/each}}
      {{#each (markersOf @markers @from @count) as |m|}}
        <span class="bd-hour-marker" style={{m.style}} data-side={{m.side}} data-test-hour-marker data-index={{m.index}}>{{m.label}}</span>
      {{/each}}
    </div>
  </div>
</template>

export default HourBars
