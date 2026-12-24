import type { TOC } from '@ember/component/template-only'
import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import type { AuditEntry } from '@benchdog-ts/core'

import type { Exposures } from '../services/api.ts'

import { NO_EXPOSURES, exposureText } from './flag-list.gts'
import HourBars from './hour-bars.gts'

const hoursOf = (exposures: Exposures, key: string) => exposures.flags[key]?.hours ?? []
const exposureLabel = (exposures: Exposures, key: string) =>
  `Exposures of ${key} by hour, ${exposureText(exposures, key)} in 24 hours`
// A marker for each change of the flag in the audit log (FR-2). The chart keeps the ones in range.
const changeMarkers = (history: readonly AuditEntry[]) =>
  history.map(e => ({ at: e.at, label: e.action }))

/**
 * The Usage tab of a flag (FR-2 of the console API data PRD): the exposures of the last 24 hours
 * by hour, with a marker for each change. The flags inspector and the flag page use it.
 */
const FlagExposures: TOC<{
  Args: {
    flagKey: string
    exposures: Exposures
    /** The start of the first hour, in Unix seconds. */
    start: number
    /** The audit entries of the flag, for the change markers. */
    history: readonly AuditEntry[]
  }
}> = <template>
  <section aria-labelledby="bd-exposures-title" data-test-flag-usage>
    <h3 class="bd-eyebrow" id="bd-exposures-title">Exposures · 24 h</h3>
    {{#if @exposures.any}}
      <HourBars
        @name="exposures"
        @label={{exposureLabel @exposures @flagKey}}
        @hours={{hoursOf @exposures @flagKey}}
        @from={{@start}}
        @count={{24}}
        @markers={{changeMarkers @history}}
      />
      <p class="bd-muted bd-hour-bars-note">
        {{exposureText @exposures @flagKey}}
        exposures. An exposure is the first evaluation of the flag for one actor in one session.
        Each dashed line is a change of the flag.
      </p>
    {{else}}
      <p class="bd-muted" title={{NO_EXPOSURES}} data-test-no-exposures>— {{NO_EXPOSURES}}.</p>
    {{/if}}
    <LinkTo @route="events" @query={{hash sel="feature_flag.evaluation"}}>The exposure events</LinkTo>
  </section>
</template>

export default FlagExposures
