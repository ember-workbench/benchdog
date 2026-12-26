import type { TOC } from '@ember/component/template-only'
import { fn } from '@ember/helper'
import { on } from '@ember/modifier'

/** A filter chip: its id (the value of the query parameter), its label and its row count. */
export interface QueryChip {
  id: string
  label: string
  /** The rows that the chip keeps. No count shows when it is `undefined`. */
  count?: number
  /** `true` for a filter that is not one of the group: a line is before it. */
  apart?: boolean
}

const eq = (a: unknown, b: unknown) => a === b
const isSet = (n: number | undefined) => n !== undefined
const value = (event: Event) => (event.target as HTMLInputElement).value

/**
 * The query bar of a list (FR-12 of the console workspace PRD): a text query and the filter chips,
 * each with its count. A chip with the id `''` is on when no other chip is. It holds no state: the page keeps the query and the chip, in its query
 * parameters, and filters its rows in the browser. A click on the chip that is on turns it off
 * (`@onChip('')`). The attributes go on the text field.
 *
 *   <QueryBar @label="Filter issues" @query={{c.q}} @onQuery={{c.setQuery}}
 *     @chips={{chips}} @active={{c.state}} @onChip={{c.setState}} />
 */
const QueryBar: TOC<{
  Element: HTMLInputElement
  Args: {
    /** The name of the text field for assistive technology. */
    label: string
    placeholder?: string
    query: string
    onQuery: (query: string) => void
    chips: readonly QueryChip[]
    /** The id of the chip that is on, or `''`. */
    active: string
    onChip: (id: string) => void
  }
}> = <template>
  <div class="bd-query-bar" role="search" aria-label={{@label}}>
    <input
      class="bd-query-input"
      type="search"
      aria-label={{@label}}
      placeholder={{@placeholder}}
      value={{@query}}
      autocomplete="off"
      spellcheck="false"
      data-test-query
      ...attributes
      {{on "input" (fn callWith @onQuery)}}
    />
    {{#if @chips.length}}
    <div class="bd-query-chips">
    {{#each @chips as |chip|}}
      {{#if chip.apart}}<span class="bd-query-divider" aria-hidden="true"></span>{{/if}}
      <button
        type="button"
        class="bd-chip"
        data-apart={{if chip.apart "true"}}
        aria-pressed={{if (eq chip.id @active) "true" "false"}}
        data-test-chip
        {{on "click" (fn @onChip (if (eq chip.id @active) "" chip.id))}}
      >{{chip.label}}{{#if (isSet chip.count)}} {{chip.count}}{{/if}}</button>
    {{/each}}
    </div>
    {{/if}}
  </div>
</template>

function callWith(onQuery: (query: string) => void, event: Event) {
  onQuery(value(event))
}

export default QueryBar
