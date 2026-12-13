import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import { htmlSafe } from '@ember/template'
import { Badge, Table } from '@ember-joinery/ember'
import type { Flag, FlagUsage } from '@benchdog-ts/core'

import type { Exposures } from '../services/api.ts'

import RelativeTime from './relative-time.gts'
import { selectRow } from '../row-select.ts'
import { type Share, servingNow, summarize } from '../summary.ts'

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

/** "today", "1 day ago", "12 days ago", or "never". */
export function ago(iso: string | null | undefined): string {
  if (!iso) return 'never'
  const days = Math.floor((Date.now() - Date.parse(iso)) / DAY)
  return days <= 0 ? 'today' : days === 1 ? '1 day ago' : `${days} days ago`
}

/** The bar fills from the left: the off variation goes last. */
const barOrder = (shares: Share[]) => [...shares.filter(s => s.tone !== 'off'), ...shares.filter(s => s.tone === 'off')]
const label = (shares: Share[]) => shares.map(s => `${s.variation} ${s.weight}%`).join(', ')
const width = (s: Share) => htmlSafe(`width: ${s.weight}%`)

/**
 * The share of each variation as a bar (WI-10 of the console workspace PRD). The off variation
 * has no fill. `@legend` adds the variations and their shares under the bar.
 */
export const RolloutBar: TOC<{ Element: HTMLElement; Args: { flag: Flag; legend?: boolean } }> =
  <template>
    {{#let (servingNow @flag) as |shares|}}
      <span class="bd-rollout-bar" role="img" aria-label={{label shares}} data-test-rollout-bar ...attributes>
        {{#each (barOrder shares) as |s|}}<span class="bd-rollout-part" data-tone={{s.tone}} style={{width s}}></span>{{/each}}
      </span>
      {{#if @legend}}
        <span class="bd-rollout-legend">
          {{#each shares as |s|}}<span><strong>{{s.variation}}</strong> {{s.weight}}%</span> {{/each}}
        </span>
      {{/if}}
    {{/let}}
  </template>

/**
 * The table of flags, with the columns of the Flags board. The key opens the flag page. A click
 * on the row or its Show link shows the flag in the inspector (the console workspace PRD, FR-1).
 */
export default class FlagList extends Component<Signature> {
  get rows() {
    return this.args.flags.map(flag => ({ flag, summary: summarize(flag), usage: this.args.usage[flag.key] }))
  }

  <template>
    <div class="bd-card bd-flag-table">
      <Table as |t|>
        <t.Header>
          <t.Row>
            <t.Head>Flag</t.Head>
            <t.Head>State</t.Head>
            <t.Head>Rollout</t.Head>
            <t.Head>Owner</t.Head>
            {{#if @exposures}}
              <t.Head class="bd-num" title="The feature_flag.evaluation events: one for each actor, flag and session">Exposures 24 h</t.Head>
            {{/if}}
            <t.Head>Last used</t.Head>
            <t.Head>Changed</t.Head>
            <t.Head>Tags</t.Head>
          </t.Row>
        </t.Header>
        <t.Body>
          {{#each this.rows as |row|}}
            <t.Row
              class="bd-selectable-row"
              data-selected={{if (eq row.flag.key @selected) "true"}}
              data-test-flag={{row.flag.key}}
              {{selectRow row.flag.key @onSelect}}
            >
              <t.Cell>
                <LinkTo class="bd-flag-key" @route="flag" @model={{row.flag.key}}>{{row.flag.key}}</LinkTo>
                {{! The keyboard way to the inspector. It shows when it has the focus. }}
                <LinkTo class="bd-visually-hidden bd-focus-shows" @route="index" @query={{hash sel=row.flag.key}} aria-label="Show {{row.flag.key}}" data-test-select-flag={{row.flag.key}}>Show</LinkTo>
              </t.Cell>
              <t.Cell class="bd-flag-state">
                <span class="bd-pill bd-dot-pill" data-tone={{row.summary.tone}} data-test-state>{{row.summary.text}}</span>
                {{#let (pendingOf @pending row.flag.key) as |n|}}
                  {{#if n}}<span class="bd-pill bd-dot-pill" data-tone="warn" data-test-pending>{{n}} pending</span>{{/if}}
                {{/let}}
              </t.Cell>
              <t.Cell><RolloutBar @flag={{row.flag}} /></t.Cell>
              <t.Cell class="bd-muted" data-test-owner>{{row.flag.owner}}</t.Cell>
              {{#if @exposures}}
                <t.Cell class="bd-num" title={{unless @exposures.any NO_EXPOSURES}} data-test-exposures>{{exposureText @exposures row.flag.key}}</t.Cell>
              {{/if}}
              <t.Cell>
                <span class="bd-muted" data-test-last-used>{{ago row.usage.lastEvaluatedAt}}</span>
                {{#if row.usage.stale}}
                  <Badge @variant="outline" title={{row.usage.staleReason}} data-test-stale>Stale</Badge>
                {{/if}}
              </t.Cell>
              <t.Cell class="bd-muted" data-test-changed>
                {{#if (isNull @changed)}}
                  <span title={{AUDIT_UNKNOWN}} data-test-changed-unknown>Not known</span>
                {{else}}
                  <RelativeTime @iso={{changedAt @changed row.flag.key}} />
                {{/if}}
              </t.Cell>
              <t.Cell class="bd-muted bd-flag-tags">{{#each row.flag.tags as |tag i|}}{{if i ", "}}{{tag}}{{/each}}</t.Cell>
            </t.Row>
          {{/each}}
        </t.Body>
      </Table>
    </div>
  </template>
}
