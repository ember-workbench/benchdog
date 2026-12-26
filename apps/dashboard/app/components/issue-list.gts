import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import type { TOC } from '@ember/component/template-only'

import type { AuditEntry } from '@benchdog-ts/core'

import type { Issue } from '../services/api.ts'
import { AUDIT_UNKNOWN } from './flag-list.gts'
import DataGrid from './data-grid.gts'
import type { DataCellSignature } from './data-grid.gts'
import IssueState from './issue-state.gts'
import RelativeTime from './relative-time.gts'
import Sparkline from './sparkline.gts'

const state = (i: Issue) => i.state
const issueText = (i: Issue) => `${i.type} ${i.message}`
const events = (i: Issue) => i.count
const eventsText = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'event' : 'events'}`
const lastSeen = (i: Issue) => i.lastSeen
const releases = (i: Issue) => i.releases.map(r => r.release).join(', ')
// The console API data PRD, FR-5 (WI-4). A row with no count of users sorts before 0.
const users = (i: Issue) => i.users ?? -1
const isNull = (value: unknown) => value === null
const dayOf = (i: Issue) => (i.hours ?? []).map(h => h.count)
const dayTotal = (i: Issue) => dayOf(i).reduce((sum, n) => sum + n, 0)
// NFR-1: a host that does not give the users or the hours has no column for them.
const hasUsers = (issues: Issue[]) => issues.some(i => i.users !== undefined)
const hasDay = (issues: Issue[]) => issues.some(i => i.hours !== undefined)

/** The title of — in the Users column (FR-5 of the console API data PRD). */
export const NO_ISSUE_USERS = 'The error records of this issue have no user id'

const Users: TOC<{ Args: { users: Issue['users'] } }> = <template>
  {{#if (isNull @users)}}
    <span title={{NO_ISSUE_USERS}} data-test-issue-users-unknown>—</span>
  {{else}}
    {{@users}}
  {{/if}}
</template>

/** The count of events in the row of a phone, with its unit. */
const EventCount: TOC<DataCellSignature<Issue>> = <template>{{eventsText @row.count}}</template>

const Day: TOC<{ Args: { issue: Issue } }> = <template>
  {{#if @issue.hours}}
    <Sparkline @label="Events · 24 h" @values={{dayOf @issue}} data-test-issue-day />
  {{else}}
    <span title="The host did not count the events of this issue by hour">—</span>
  {{/if}}
</template>

const Suspect: TOC<{ Args: { suspects: Record<string, AuditEntry[]> | null | undefined; flag: string } }> = <template>
  {{#if (isNull @suspects)}}
    <span class="bd-muted" title={{AUDIT_UNKNOWN}} data-test-suspect-unknown>Not known</span>
  {{else if @flag}}
    <span class="bd-pill bd-dot-pill bd-mono" data-tone="partial" data-test-suspect-cell>{{@flag}}</span>
  {{else}}
    <span class="bd-muted" data-test-no-suspect>None found</span>
  {{/if}}
</template>

/**
 * The issues: the state, the error type and message (a link that selects it), the number of
 * events and of users, the events of the last 24 hours, the last event and the releases.
 */
const IssueList: TOC<{
  Element: HTMLElement
  Args: {
    issues: Issue[]
    /** The suspect changes of each issue, by fingerprint (FR-7 of the console PRD). `null`: the audit log could not be read. */
    suspects?: Record<string, AuditEntry[]> | null
    /** The fingerprint of the issue in the inspector, or `''`. */
    selected?: string
    onSelect?: (fingerprint: string) => void
  }
}> = <template>
  <section class="bd-card" role="region" aria-label="Issues" ...attributes>
    <DataGrid
      @label="Issues"
      @rows={{@issues}}
      @rowId={{issueId}}
      @maxRows={{15}}
      @onRowActivate={{@onSelect}}
      @rowTone={{toneOf @selected}}
      as |g|
    >
      {{! The state as a dot and a word: red for open, amber for regressed, grey for the rest. }}
      <g.Column @id="state" @at="meta" @label="State" @value={{state}} @sortable={{true}} @minSize={{112}}>
        <:cell as |c|><IssueState @state={{c.data.state}} /></:cell>
      </g.Column>
      {{! The error type and the message: a link that selects the issue (FR-1, FR-2 of the console PRD). }}
      <g.Column @id="issue" @at="title" @label="Issue" @value={{issueText}} @sortable={{true}} @flex={{4}} @minSize={{240}}>
        <:cell as |c|><LinkTo @route="issues" @query={{hash sel=c.data.fingerprint}}><span class="bd-mono">{{c.data.type}}</span> {{c.data.message}}</LinkTo></:cell>
      </g.Column>
      <g.Column @id="events" @at="end" @phoneCell={{EventCount}} @label="Events" @value={{events}} @sortable={{true}} @align="end" />
      {{#if (hasUsers @issues)}}
        <g.Column @id="users" @label="Users" @value={{users}} @sortable={{true}} @align="end" @minSize={{72}}>
          <:cell as |c|>
            <Users @users={{c.data.users}} />
          </:cell>
        </g.Column>
      {{/if}}
      {{#if (hasDay @issues)}}
        <g.Column @id="day" @label="Events · 24 h" @value={{dayTotal}} @sortable={{true}} @minSize={{96}}>
          <:cell as |c|>
            <Day @issue={{c.data}} />
          </:cell>
        </g.Column>
      {{/if}}
      {{! The flag change in the 60 minutes before the first event (FR-7 of the console PRD). }}
      <g.Column @id="suspect" @label="Suspect change" @value={{suspectOf @suspects}} @sortable={{true}} @minSize={{168}}>
        <:cell as |c|>
          <Suspect @suspects={{@suspects}} @flag={{c.text}} />
        </:cell>
      </g.Column>
      {{! The age of the last event (FR-13 of the console PRD); the sort uses the ISO time. }}
      <g.Column @id="last-seen" @at="sub" @label="Last seen" @value={{lastSeen}} @sortable={{true}} @minSize={{112}}>
        <:cell as |c|><RelativeTime @iso={{c.data.lastSeen}} /></:cell>
      </g.Column>
      <g.Column @id="releases" @label="Releases" @value={{releases}} @sortable={{true}} @minSize={{120}} @cellKind="cheap">
        <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
      </g.Column>
    </DataGrid>
  </section>
</template>

/** The flag of the newest suspect change of an issue, or `''`. */
const suspectOf = (suspects?: Record<string, AuditEntry[]> | null) => (i: Issue) =>
  suspects?.[i.fingerprint]?.[0]?.flag ?? ''

/** `selected` for the row of the issue in the inspector. */
const toneOf = (selected: string | undefined) => (i: Issue) =>
  selected && i.fingerprint === selected ? 'selected' : undefined

function issueId(i: Issue) {
  return i.fingerprint
}

export default IssueList
