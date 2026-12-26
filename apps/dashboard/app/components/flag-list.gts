import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import { Badge, Table } from '@ember-joinery/ember'
import type { TableParts } from '@ember-joinery/ember'
import type { Flag, FlagUsage } from '@benchdog-ts/core'

import type { Exposures } from '../services/api.ts'

import { Peg } from './peg.gts'
import RelativeTime from './relative-time.gts'
import { selectRow } from '../row-select.ts'
import { servingOf } from '../summary.ts'

interface Signature {
  Args: {
    /** The flags to show, in order: the page filters them. */
    flags: Flag[]
    usage: Record<string, FlagUsage>
    /** The time of the last change of each flag, from the audit log. `null`: it could not be read. */
    changed?: Record<string, string> | null
    /** The count of the changes of each flag that wait in Approvals. */
    pending?: Record<string, number>
    /**
     * Exposures 24 h (WI-1 of the console API data PRD). With no value, the list has no column:
     * the host has no Observe store (NFR-1).
     */
    exposures?: Exposures | null
    /** The key of the flag in the inspector, or `''`. */
    selected?: string
    onSelect?: (key: string) => void
  }
}

const DAY = 86_400_000
const eq = (a: unknown, b: unknown) => a === b
const isNull = (value: unknown) => value === null
const changedAt = (map: Record<string, string> | null | undefined, key: string) => map?.[key]

/** The title of "Not known" when the dashboard could not read the audit log. */
export const AUDIT_UNKNOWN = 'The audit log could not be read.'
/** The title of — when the environment has no exposure event (FR-1). */
export const NO_EXPOSURES = 'This environment has no exposure events in the last 24 hours'
/** The count of a flag: 0 is a known zero, as the environment has other exposures. */
export const exposureText = (exposures: Exposures, key: string) =>
  exposures.any ? (exposures.flags[key]?.total ?? 0).toLocaleString('en-US') : '—'
const pendingOf = (map: Record<string, number> | undefined, key: string) => map?.[key]

/** "today", "1 day ago", "12 days ago", or "Never". */
export function ago(iso: string | null | undefined): string {
  if (!iso) return 'Never'
  const days = Math.floor((Date.now() - Date.parse(iso)) / DAY)
  return days <= 0 ? 'today' : days === 1 ? '1 day ago' : `${days} days ago`
}

type Row = FlagList['rows'][number]

const KeyCell: TOC<{ Args: { row: Row } }> = <template>
  <LinkTo class="bd-flag-key" @route="flag" @model={{@row.flag.key}}>{{@row.flag.key}}</LinkTo>
  {{! The keyboard way to the inspector. It shows when it has the focus. }}
  <LinkTo class="bd-visually-hidden bd-focus-shows" @route="index" @query={{hash sel=@row.flag.key}} aria-label="Show {{@row.flag.key}}" data-test-select-flag={{@row.flag.key}}>Show</LinkTo>
  {{#if @row.usage.stale}}
    <Badge @variant="outline" title={{@row.usage.staleReason}} data-test-stale>Stale</Badge>
  {{/if}}
  <div class="bd-flag-owner" data-test-owner>{{if @row.flag.owner @row.flag.owner "No owner"}}</div>
</template>

/** Who gets the flag: the peg and the words. A flag that serves nobody is grey. */
const ServingCell: TOC<{ Args: { row: Row; pending: Record<string, number> | undefined } }> = <template>
  <span class="bd-serving-cell" data-kind={{@row.serving.kind}}><Peg @serving={{@row.serving}} /><span data-test-state>{{@row.serving.text}}</span></span>
  {{#let (pendingOf @pending @row.flag.key) as |n|}}
    {{#if n}}<span class="bd-pill bd-dot-pill" data-tone="warn" data-test-pending>{{n}} pending</span>{{/if}}
  {{/let}}
</template>

const ChangedCell: TOC<{ Args: { changed: Record<string, string> | null | undefined; flagKey: string } }> = <template>
  {{#if (isNull @changed)}}
    <span title={{AUDIT_UNKNOWN}} data-test-changed-unknown>Not known</span>
  {{else}}
    <RelativeTime @iso={{changedAt @changed @flagKey}} @words={{true}} />
  {{/if}}
</template>

const HeadRow: TOC<{ Args: { table: TableParts; exposures: Exposures | null | undefined } }> = <template>
  <@table.Row>
    <@table.Head>Flag</@table.Head>
    <@table.Head>Serving</@table.Head>
    {{#if @exposures}}
      <@table.Head class="bd-num bd-align-end" title="The feature_flag.evaluation events: one for each actor, flag and session">Exposures, 24 h</@table.Head>
    {{/if}}
    <@table.Head>Changed</@table.Head>
  </@table.Row>
</template>

/**
 * The table of flags: the key with its owner, who gets the flag, the exposures and the last change.
 * The inspector has the tags and the last use. The key opens the flag page. A click
 * on the row or its Show link shows the flag in the inspector (the console workspace PRD, FR-1).
 */
export default class FlagList extends Component<Signature> {
  get rows() {
    return this.args.flags.map(flag => ({ flag, serving: servingOf(flag), usage: this.args.usage[flag.key] }))
  }

  <template>
    <div class="bd-card bd-flag-table">
      <Table as |t|>
        <t.Header>
          <HeadRow @table={{t}} @exposures={{@exposures}} />
        </t.Header>
        <t.Body>
          {{#each this.rows as |row|}}
            <t.Row
              class="bd-selectable-row"
              data-selected={{if (eq row.flag.key @selected) "true"}}
              data-test-flag={{row.flag.key}}
              {{selectRow row.flag.key @onSelect}}
            >
              <t.Cell data-at="title"><KeyCell @row={{row}} /></t.Cell>
              <t.Cell class="bd-flag-state" data-at="meta"><ServingCell @row={{row}} @pending={{@pending}} /></t.Cell>
              {{#if @exposures}}
                <t.Cell class="bd-num bd-align-end" title={{unless @exposures.any NO_EXPOSURES}} data-test-exposures>{{exposureText @exposures row.flag.key}}</t.Cell>
              {{/if}}
              <t.Cell class="bd-muted" data-at="sub" data-test-changed>
                <ChangedCell @changed={{@changed}} @flagKey={{row.flag.key}} />
              </t.Cell>
            </t.Row>
          {{/each}}
        </t.Body>
      </Table>
    </div>
  </template>
}
