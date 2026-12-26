import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import type { EventCount, EventsFile, RejectCount } from '@benchdog-ts/core'

import DataGrid from './data-grid.gts'
import Sparkline from './sparkline.gts'

const DAY = 86_400_000

export interface EventRow {
  name: string
  count: number
  schema: string
  /** The count on each of the 7 days from `from`, oldest first. `[]` with no `from`. */
  days: number[]
  /**
   * The distinct users of the name (WI-2 of the console API data PRD). `null` when no event of
   * the name has an identity, and 0 for a name of the events file with no event.
   */
  users: number | null
}

/**
 * The total of each event name, with the names of the events file that have no event, by name.
 * With `from` (the start of the 7 days, ISO 8601), each row also has its count on each day.
 */
export function eventRows(
  counts: EventCount[],
  events: EventsFile | null,
  from?: string,
  users?: Record<string, number | null> | null,
): EventRow[] {
  const totals = new Map<string, number>()
  const days = new Map<string, number[]>()
  const start = from ? Date.parse(from) : NaN
  const series = (name: string) => days.get(name) ?? days.set(name, [0, 0, 0, 0, 0, 0, 0]).get(name)!
  for (const c of counts) {
    totals.set(c.name, (totals.get(c.name) ?? 0) + c.count)
    const day = Math.floor((Date.parse(c.bucket) - start) / DAY)
    if (day >= 0 && day < 7) series(c.name)[day]! += c.count
  }
  for (const name of Object.keys(events?.events ?? {})) {
    if (!totals.has(name)) totals.set(name, 0)
  }
  const known = events?.events ?? null
  return [...totals.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, count]) => ({
      name,
      count,
      schema: known === null ? 'No events file' : Object.hasOwn(known, name) ? 'In the file' : 'Not in the file',
      days: Number.isNaN(start) ? [] : series(name),
      users: count === 0 ? 0 : (users?.[name] ?? null),
    }))
}

/** The tone of the badge of a schema state. */
export const schemaTone = (schema: string) =>
  schema === 'In the file' ? 'on' : schema === 'Not in the file' ? 'warn' : 'off'

const name = (r: { name: string }) => r.name
const count = (r: { count: number }) => r.count
const schema = (r: EventRow) => r.schema
const reason = (r: RejectCount) => r.reason
// A row with no count of users sorts before 0.
const usersOf = (r: EventRow) => r.users ?? -1
const usersText = (r: EventRow) => (r.users === null ? '—' : r.users.toLocaleString('en-US'))
const isNull = (value: unknown) => value === null

/** The title of — in the Users column (FR-3 of the console API data PRD). */
export const NO_EVENT_USERS = 'No event of this name has a user id or an anonymous id'

interface Signature {
  Element: HTMLDivElement
  Args: {
    /** The counts of each event name in each bucket. */
    counts: EventCount[]
    rejects: RejectCount[]
    /** The events file, or `null` when none is uploaded. */
    events: EventsFile | null
    /** The start of the 7 days (ISO 8601), for the "Last 7 days" sparkline. */
    from?: string
    /**
     * The distinct users of each name (WI-2 of the console API data PRD). With no value, the grid
     * has no Users column: the host does not give it (NFR-1).
     */
    users?: Record<string, number | null> | null
    /** Keeps only the rows that it gives `true` for: the query and the chip of the page. */
    keep?: (row: EventRow) => boolean
    /** The name of the event in the inspector, or `''`. */
    selected?: string
    onSelect?: (name: string) => void
  }
}

const Users: TOC<{ Args: { row: EventRow } }> = <template>
  {{#if (isNull @row.users)}}
    <span title={{NO_EVENT_USERS}} data-test-event-users-unknown>—</span>
  {{else}}
    {{usersText @row}}
  {{/if}}
</template>

const NoEvents: TOC<{ Args: { filtered: boolean } }> = <template>
  {{#if @filtered}}
    <p class="bd-card-padded bd-muted" data-test-no-match>No events match the filter.</p>
  {{else}}
    <p class="bd-card-padded bd-muted">No events in this time. Send one with track().</p>
  {{/if}}
</template>

const Rejects: TOC<{ Args: { rejects: RejectCount[] } }> = <template>
  {{#if @rejects.length}}
    <DataGrid @label="Rejected events" @rows={{@rejects}} as |g|>
      <g.Column @id="name" @at="title" @label="Name" @value={{name}} @sortable={{true}} @flex={{2}} @minSize={{160}} @cellKind="cheap">
        <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
      </g.Column>
      <g.Column @id="reason" @at="meta" @label="Reason" @value={{reason}} @sortable={{true}} @flex={{2}} @minSize={{160}} @cellKind="cheap">
        <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
      </g.Column>
      <g.Column @id="count" @at="end" @label="Count" @value={{count}} @sortable={{true}} @align="end" />
    </DataGrid>
  {{else}}
    <p class="bd-card-padded bd-muted">No rejected events.</p>
  {{/if}}
</template>

/**
 * The events of a time range: the count of each name, if the events file has the name, and the
 * events that the ingest rejected, with the reason.
 */
export default class EventsSummary extends Component<Signature> {
  /** `selected` for the row of the event in the inspector. */
  get tone() {
    const selected = this.args.selected
    return (r: EventRow) => (selected && r.name === selected ? 'selected' : undefined)
  }

  /** `true` when the query or the chip hides each row of the range. */
  get filtered(): boolean {
    return Boolean(this.args.keep) && eventRows(this.args.counts, this.args.events).length > 0
  }

  get rows(): EventRow[] {
    const rows = eventRows(this.args.counts, this.args.events, this.args.from, this.args.users)
    return this.args.keep ? rows.filter(this.args.keep) : rows
  }

  <template>
    <div class="bd-events-summary" role="region" aria-label="Event summary" ...attributes>
      <section class="bd-card" aria-labelledby="bd-events-title">
        <div class="bd-card-head bd-events-head"><h2 id="bd-events-title">Events</h2></div>
        {{#if this.rows.length}}
          <DataGrid
            @label="Events"
            @rows={{this.rows}}
            @rowId={{name}}
            @maxRows={{15}}
            @onRowActivate={{@onSelect}}
            @rowTone={{this.tone}}
            as |g|
          >
            {{! The name: a link that selects the event (FR-1, FR-2 of the console PRD). }}
            <g.Column @id="name" @at="title" @label="Event" @value={{name}} @sortable={{true}} @flex={{2}} @minSize={{160}}>
              <:cell as |c|><LinkTo @route="events" @query={{hash sel=c.data.name}} class="bd-mono">{{c.data.name}}</LinkTo></:cell>
            </g.Column>
            {{#if @from}}
              <g.Column @id="days" @label="Last 7 days" @value={{count}} @minSize={{120}}>
                <:cell as |c|><Sparkline @label="Last 7 days" @values={{c.data.days}} data-test-sparkline /></:cell>
              </g.Column>
            {{/if}}
            <g.Column @id="count" @at="end" @label="Count" @value={{count}} @sortable={{true}} @align="end" />
            {{#if @users}}
              <g.Column @id="users" @at="fact" @label="Users" @value={{usersOf}} @sortable={{true}} @align="end">
                <:cell as |c|>
                  <Users @row={{c.data}} />
                </:cell>
              </g.Column>
            {{/if}}
            <g.Column @id="schema" @at="meta" @label="In the file" @value={{schema}} @sortable={{true}} @minSize={{144}}>
              <:cell as |c|><span class="bd-status-badge" data-tone={{schemaTone c.data.schema}}>{{c.text}}</span></:cell>
            </g.Column>
          </DataGrid>
        {{else}}
          <NoEvents @filtered={{this.filtered}} />
        {{/if}}
      </section>
      <section class="bd-card" aria-labelledby="bd-rejects-title">
        <div class="bd-card-head">
          <h2 id="bd-rejects-title">Rejected events</h2>
          <p class="bd-subtitle">The events that do not match the events file. They are not in the counts.</p>
        </div>
        <Rejects @rejects={{@rejects}} />
      </section>
    </div>
  </template>
}
