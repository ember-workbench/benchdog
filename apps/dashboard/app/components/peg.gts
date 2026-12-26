import type { TOC } from '@ember/component/template-only'

import type { Serving } from '../summary.ts'

const eq = (a: unknown, b: unknown) => a === b

/** The height of the raised part: `full` px at 100%. A small share is still a part to see. */
const raised = (share: number, full: number) => Math.max(2, (full * share) / 100)

/** The raised part of a peg: round at the top, flat on the bench at `bench`. */
const pegPath = (o: { left: number; width: number; bench: number; full: number; radius: number }, share: number) => {
  const height = raised(share, o.full)
  const r = Math.min(o.radius, height)
  const top = o.bench - height
  return `M${o.left} ${o.bench}V${top + r}a${r} ${r} 0 0 1 ${r} ${-r}h${o.width - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}V${o.bench}Z`
}

const small = (share: number) => pegPath({ left: 5.5, width: 9, bench: 18, full: 16, radius: 1.5 }, share)
const large = (share: number) => pegPath({ left: 48, width: 44, bench: 120, full: 106, radius: 7 }, share)

/**
 * The peg of the bench: raised to its share for a flag that serves a share, an outline for named
 * actors or a rule, and under the bench for a flag that serves nobody. The words beside it say the
 * same, so assistive technology does not read it.
 */
export const Peg: TOC<{ Element: SVGSVGElement; Args: { serving: Serving } }> = <template>
  <svg class="bd-peg" width="20" height="24" viewBox="0 0 20 24" aria-hidden="true" data-test-peg={{@serving.kind}} ...attributes>
    {{#if (eq @serving.kind "off")}}
      <path class="bd-peg-down" d="M6 21.5h8" />
    {{else if (eq @serving.kind "named")}}
      <rect class="bd-peg-named" x="6" y="3" width="8" height="15" rx="1.5" />
    {{else}}
      <path class="bd-peg-up" d={{small @serving.share}} />
    {{/if}}
    <path class="bd-peg-line" d="M0 19h20" />
  </svg>
</template>

const GRAIN =
  'M6 133c14-3 24 3 36 0M98 132c14 3 24-3 36 0M6 146c12 3 26-2 36 1M98 147c12-3 26 3 36 0M6 158c14-2 24 2 36 0M98 158c14 2 24-2 36 0'

/** The figure of the inspector: the peg in the bench, with the number and who gets the flag. */
export const PegFigure: TOC<{ Element: HTMLDivElement; Args: { serving: Serving } }> = <template>
  <div class="bd-peg-figure" ...attributes>
    <svg width="140" height="168" viewBox="0 0 140 168" aria-hidden="true">
      <path class="bd-peg-outline" data-named={{if (eq @serving.kind "named") "true"}} d="M48 120V22a8 8 0 0 1 8-8h28a8 8 0 0 1 8 8v98" />
      {{#if @serving.share}}<path class="bd-peg-up" data-test-peg-raised d={{large @serving.share}} />{{/if}}
      <rect class="bd-bench" y="120" width="140" height="48" />
      <rect class="bd-peg-in" data-off={{if (eq @serving.kind "off") "true"}} x="48" y="120" width="44" height="48" />
      <path class="bd-bench-grain" d={{GRAIN}} />
    </svg>
    <p>
      <strong class="bd-peg-lead" data-long={{if (isLong @serving.lead) "true"}} data-test-serving-lead>{{@serving.lead}}</strong>
      <span class="bd-muted">{{@serving.rest}}</span>
    </p>
  </div>
</template>

const isLong = (lead: string) => lead.length > 6

