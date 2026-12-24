import type { TOC } from '@ember/component/template-only'

/** The SVG points of a line through the values, in a box of 100 × 24. */
const points = (values: readonly number[]) => {
  const max = Math.max(1, ...values)
  const step = values.length > 1 ? 100 / (values.length - 1) : 0
  return values.map((v, i) => `${(i * step).toFixed(1)},${(22 - (v / max) * 20).toFixed(1)}`).join(' ')
}

/** One bar for each value, in a box of 100 × 40, with a gap of 2 between bars. */
const bars = (values: readonly number[]) => {
  const max = Math.max(1, ...values)
  const width = values.length ? 100 / values.length : 0
  return values.map((v, i) => {
    const height = Math.max(1, (v / max) * 40)
    return { x: (i * width + 1).toFixed(1), y: (40 - height).toFixed(1), width: (width - 2).toFixed(1), height: height.toFixed(1) }
  })
}

const labelOf = (label: string, values: readonly number[]) => `${label}: ${values.join(', ')}`

/**
 * A small chart of a series, such as the count of an event on each day (the console workspace
 * PRD, WI-13): a line, or bars with `@bars`. Its accessible name is `@label` and the values.
 *
 *   <Sparkline @label="Last 7 days" @values={{row.days}} />
 *   <Sparkline @label="Count per day" @values={{row.days}} @bars={{true}} />
 */
const Sparkline: TOC<{
  Element: SVGSVGElement
  Args: { label: string; values: readonly number[]; bars?: boolean }
}> = <template>
  {{#if @bars}}
    <svg class="bd-day-bars" viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label={{labelOf @label @values}} ...attributes>
      {{#each (bars @values) as |b|}}
        <rect x={{b.x}} y={{b.y}} width={{b.width}} height={{b.height}} rx="0.5" />
      {{/each}}
    </svg>
  {{else}}
    <svg class="bd-sparkline" viewBox="0 0 100 24" preserveAspectRatio="none" role="img" aria-label={{labelOf @label @values}} ...attributes>
      <polyline points={{points @values}} vector-effect="non-scaling-stroke" />
    </svg>
  {{/if}}
</template>

export default Sparkline
