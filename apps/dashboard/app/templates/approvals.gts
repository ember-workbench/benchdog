import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import { on } from '@ember/modifier'
import { concat, fn, hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import type RouterService from '@ember/routing/router-service'
import { Button, Table, Textarea } from '@ember-joinery/ember'
import type { Approval, AuditEntry, FlagSet } from '@benchdog-ts/core'

import { changeDiff, describe, kindOf, subjectOf } from '../approval-diff.ts'
import KeyHints from '../components/key-hints.gts'
import ListInspector from '../components/list-inspector.gts'
import PageToolbar from '../components/page-toolbar.gts'
import RelativeTime from '../components/relative-time.gts'
import type ApprovalsController from '../controllers/approvals.ts'
import { selectRow } from '../row-select.ts'
import type ApiService from '../services/api.ts'
import type { Issue } from '../services/api.ts'
import type SessionService from '../services/session.ts'
import { RELATED_UNKNOWN, eventCount, suspectIssues } from '../suspect-changes.ts'
import ErrorAlert from '../components/error-alert.gts'

/** The change that waits, as JSON: the flag or the segment that it saves, or the key that it deletes. */
const changeJson = (a: Approval) => JSON.stringify(a.change, null, 2)
const eq = (a: unknown, b: unknown) => a === b
const marked = (sign: string) => sign !== ' '
const tabs = (a: Approval) => [
  { id: 'diff', label: 'Diff' },
  { id: 'change', label: kindOf(a.change) },
]
/** The badge and the tone of a request in the inspector. */
const BADGES = new Map([
  ['applied', ['Applied', 'on']],
  ['approved', ['Approved', 'on']],
  ['rejected', ['Rejected', 'off']],
])
const badgeOf = (a: Approval) => BADGES.get(a.state)?.[0] ?? 'Pending'
const toneOf = (a: Approval) => BADGES.get(a.state)?.[1] ?? 'warn'
const decisionOf = (a: Approval) => (a.state === 'rejected' ? 'Rejected' : 'Approved')
/** The stored states of the Approved and Rejected chips. */
const DECIDED_CHIPS = new Map([
  ['approved', ['applied', 'approved']],
  ['rejected', ['rejected']],
])
const NO_ROWS = new Map([
  ['approved', 'No approved changes in'],
  ['rejected', 'No rejected changes in'],
  ['', 'No changes wait for an approval in'],
])
const emptyText = (chip: string, environment: string) =>
  `${NO_ROWS.get(chip) ?? 'You have no change that waits in'} ${environment}.`
/** The keys that work on this page (FR-3). */
const KEYS = [
  { keys: ['J', 'K'], does: 'move' },
  { keys: ['Esc'], does: 'close inspector' },
]

const DecidedAt: TOC<{ Args: { at: string | null | undefined } }> = <template>
  {{#if @at}}
    <RelativeTime @iso={{@at}} />
  {{else}}
    <span title="This request was decided before Benchdog kept the decision time" data-test-decided-unknown>—</span>
  {{/if}}
</template>

const Chips: TOC<{ Args: { page: ApprovalsPage; controller: ApprovalsController } }> = <template>
  <div class="bd-query-chips">
  {{#each @page.chips as |chip|}}
    <button
      type="button"
      class="bd-chip"
      aria-pressed={{if (eq chip.id @controller.chip) "true" "false"}}
      data-test-chip
      {{on "click" (fn @controller.setChip chip.id)}}
    >{{chip.label}}</button>
  {{/each}}
  </div>
</template>

const ApprovalTable: TOC<{ Args: { page: ApprovalsPage; controller: ApprovalsController } }> = <template>
  <div class="bd-card">
    <Table as |t|>
      <t.Header>
        <t.Row>
          <t.Head>Change</t.Head>
          <t.Head>Kind</t.Head>
          <t.Head>Asked by</t.Head>
          {{#if @page.decidedStates}}
            <t.Head>Decided by</t.Head>
            <t.Head>Reason</t.Head>
            <t.Head>Decided</t.Head>
          {{else}}
            <t.Head>Reason</t.Head>
            <t.Head>Waiting</t.Head>
          {{/if}}
        </t.Row>
      </t.Header>
      <t.Body>
        {{#each @page.shown as |row|}}
          <t.Row
            class="bd-selectable-row"
            data-selected={{if (eq row.approval.id @controller.sel) "true"}}
            data-test-approval={{row.approval.id}}
            {{selectRow row.approval.id @page.select}}
          >
            <t.Cell data-at="title"><LinkTo @route="approvals" @query={{hash sel=row.approval.id}} class="bd-row-link">{{row.text}}</LinkTo></t.Cell>
            <t.Cell data-at="end"><span class="bd-pill bd-dot-pill" data-tone={{if (eq row.kind "Flag") "partial" "off"}}>{{row.kind}}</span></t.Cell>
            <t.Cell data-at="meta">{{row.approval.requestedBy}}</t.Cell>
            {{#if @page.decidedStates}}
              <t.Cell>{{row.approval.decidedBy}}</t.Cell>
              <t.Cell class="bd-muted bd-wrap">{{row.approval.decisionReason}}</t.Cell>
              <t.Cell class="bd-muted" data-at="sub">
                <DecidedAt @at={{row.approval.decidedAt}} />
              </t.Cell>
            {{else}}
              <t.Cell class="bd-muted bd-wrap">{{row.approval.reason}}</t.Cell>
              <t.Cell class="bd-muted" data-at="sub"><RelativeTime @iso={{row.approval.requestedAt}} /></t.Cell>
            {{/if}}
          </t.Row>
        {{/each}}
      </t.Body>
    </Table>
  </div>
</template>

/** The diff of the change, or its JSON. */
const Change: TOC<{ Args: { page: ApprovalsPage; approval: Approval; tab: string } }> = <template>
  {{#if (eq @tab "change")}}
    <pre class="bd-card bd-json" data-test-approval-change>{{changeJson @approval}}</pre>
  {{else}}
    <div class="bd-diff" data-test-approval-diff>
      {{#each (@page.diff @approval) as |line|}}
        <div data-sign={{line.sign}}>{{#if (marked line.sign)}}{{line.sign}} {{/if}}{{line.text}}</div>
      {{/each}}
    </div>
    <p class="bd-muted">“{{@approval.reason}}”</p>
  {{/if}}
</template>

const DecisionLine: TOC<{ Args: { approval: Approval } }> = <template>
  {{#if @approval.decidedBy}}
    <p class="bd-muted" data-test-approval-decision>
      {{decisionOf @approval}} by {{@approval.decidedBy}} ·
      {{#if @approval.decidedAt}}<RelativeTime @iso={{@approval.decidedAt}} />{{else}}<span title="This request was decided before Benchdog kept the decision time">—</span>{{/if}}
      · “{{@approval.decisionReason}}”
    </p>
  {{/if}}
</template>

const HealthIssue: TOC<{ Args: { issue: Issue; here: boolean } }> = <template>
  <p><span class="bd-mono">{{@issue.type}}</span> {{@issue.message}} · {{eventCount @issue.count}}</p>
  {{#if @here}}
    <LinkTo @route="issues" @query={{hash sel=@issue.fingerprint}}>Open the issue</LinkTo>
  {{/if}}
</template>

/** The health of a flag change (FR-8). A change with no new issue shows nothing. */
const Health: TOC<{ Args: { health: ReturnType<ApprovalsPage['healthOf']> } }> = <template>
  {{#if @health.unknown}}
    <section class="bd-callout" aria-labelledby="bd-health-title" data-test-approval-health-unknown>
      <p><strong id="bd-health-title">Health of {{@health.flag}}</strong></p>
      <p><span class="bd-muted" title={{RELATED_UNKNOWN}}>Not known</span></p>
    </section>
  {{else if @health}}
    <section class="bd-callout" data-tone="danger" aria-labelledby="bd-health-title" data-test-approval-health>
      <p><strong id="bd-health-title">New issue{{#unless @health.here}} in {{@health.env}}{{/unless}} after the last change of {{@health.flag}}</strong></p>
      {{#each @health.issues as |issue|}}
        <HealthIssue @issue={{issue}} @here={{@health.here}} />
      {{/each}}
    </section>
  {{/if}}
</template>

const DecisionForm: TOC<{ Args: { page: ApprovalsPage; approval: Approval } }> = <template>
  <label class="fw-label" for="bd-decision-reason">Reason for the decision</label>
  <Textarea
    id="bd-decision-reason"
    class="bd-reason"
    aria-describedby="bd-decision-hint"
    placeholder="Why do you approve or reject?"
    data-test-decision-reason
    @value={{@page.reason}}
    @onValueChange={{@page.setReason}}
  />
  <p class="fw-hint" id="bd-decision-hint">Kept in the audit log with the decision.</p>
  <div class="bd-actions">
    <Button data-test-approve {{on "click" (fn @page.decide @approval.id "approve")}}>Approve</Button>
    <Button @variant="outline" data-test-reject {{on "click" (fn @page.decide @approval.id "reject")}}>Reject</Button>
  </div>
</template>

/** The form for an approver, or why the user cannot decide. */
const Decide: TOC<{ Args: { page: ApprovalsPage; row: ApprovalsPage['shown'][number] } }> = <template>
  {{#if @row.canDecide}}
    <DecisionForm @page={{@page}} @approval={{@row.approval}} />
  {{else if @row.own}}
    <p class="bd-muted" data-test-approval-own>You cannot approve your own change.</p>
  {{else if (eq @row.approval.state "pending")}}
    <p class="bd-muted">You need the approver role to decide.</p>
  {{/if}}
</template>

/**
 * The changes that wait for a second person, with the selected change in the inspector (the
 * console workspace PRD, FR-1 to FR-3): its change, the reason field, Approve and Reject.
 */
export default class ApprovalsPage extends Component<{
  Args: {
    model: {
      approvals: Approval[]
      decided: Approval[]
      set: FlagSet
      /** The audit log and the issues of the environment that the health box reads (FR-8). */
      health: { env: string; entries: AuditEntry[] | null; issues: Issue[] | null }
    }
    controller: ApprovalsController
  }
}> {
  @service declare api: ApiService
  @service declare session: SessionService
  @service declare router: RouterService
  @tracked reason = ''
  @tracked error = ''

  get me() {
    return this.session.me?.user.id
  }

  get rows() {
    return this.rowsOf(this.args.model.approvals)
  }

  /** The decided requests, newest decision first (console API data PRD, FR-7). */
  get decidedRows() {
    return this.rowsOf(this.args.model.decided)
  }

  rowsOf(approvals: Approval[]) {
    const canDecide = this.session.can('approver')
    return approvals.map(approval => ({
      approval,
      text: describe(approval.change),
      kind: kindOf(approval.change),
      own: approval.state === 'pending' && approval.requestedBy === this.me,
      canDecide: canDecide && approval.state === 'pending' && approval.requestedBy !== this.me,
    }))
  }

  /** The stored states of the chip when it is Approved or Rejected, else `undefined`. */
  get decidedStates() {
    return DECIDED_CHIPS.get(this.args.controller.chip)
  }

  /** The rows of the chip: each change, or the changes that the user asked for. */
  get shown() {
    const states = this.decidedStates
    if (states) return this.decidedRows.filter(r => states.includes(r.approval.state))
    return this.args.controller.chip === 'mine' ? this.rows.filter(r => r.own) : this.rows
  }

  /**
   * The chips of the board. Approved and Rejected have no count: the API gives the newest 200
   * decided requests only, so a count can be false.
   */
  get chips() {
    return [
      { id: '', label: `Pending ${this.rows.length}` },
      { id: 'approved', label: 'Approved' },
      { id: 'rejected', label: 'Rejected' },
      { id: 'mine', label: `Mine ${this.rows.filter(r => r.own).length}` },
    ]
  }

  get ids() {
    return this.shown.map(r => r.approval.id)
  }

  get selected() {
    const sel = this.args.controller.sel
    return [...this.rows, ...this.decidedRows].find(row => row.approval.id === sel)
  }

  /**
   * The health of a flag change (FR-8): the issues first seen in the 60 minutes after the last
   * change of the flag. A segment change has none. `unknown` when the issues or the audit log could
   * not be read.
   */
  healthOf = (a: Approval) => {
    if (kindOf(a.change) !== 'Flag') return null
    const { env, entries, issues } = this.args.model.health
    const flag = subjectOf(a.change)
    if (!entries || !issues) return { unknown: true, flag, issues: [], env, here: true }
    const found = suspectIssues(flag, entries, issues)
    return found.length
      ? { unknown: false, flag, issues: found, env, here: env === this.session.environment }
      : null
  }

  diff = (a: Approval) => changeDiff(a.change, this.args.model.set)

  /** A new selection starts with an empty reason and no error. */
  select = (id: string) => {
    this.reason = ''
    this.error = ''
    this.args.controller.select(id)
  }

  setReason = (value: string) => (this.reason = value)

  decide = async (id: string, decision: 'approve' | 'reject') => {
    this.error = ''
    if (!this.reason.trim()) {
      this.error = 'Say why, in the reason field.'
      return
    }
    try {
      await this.api.decide(this.session.environment, id, decision, this.reason)
      this.reason = ''
      // The route opens the next change of the queue.
      this.args.controller.close()
      await this.router.refresh()
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  <template>
    <ListInspector
      @label="Approval"
      @selected={{@controller.sel}}
      @ids={{this.ids}}
      @onSelect={{this.select}}
      @onClose={{@controller.close}}
    >
      <:list>
        <PageToolbar @title="Approvals" @sub={{concat "changes in " this.session.environment " that wait for a second person"}} />
        <div class="bd-query-bar">
          {{! The list has no text query: the chips are its filter. }}
          <Chips @page={{this}} @controller={{@controller}} />
        </div>
        {{#if this.shown.length}}
          <ApprovalTable @page={{this}} @controller={{@controller}} />
        {{else}}
          <div class="bd-card bd-empty-state">
            <svg class="bd-empty-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.5 3.5 5v4.5c0 4 2.8 6.8 6.5 8 3.7-1.2 6.5-4 6.5-8V5L10 2.5Z" /><path d="m7 10 2 2 4-4" /></svg>
            <p class="bd-empty" data-test-empty>
              {{emptyText @controller.chip this.session.environment}}
            </p>
          </div>
        {{/if}}
        <KeyHints @keys={{KEYS}} />
      </:list>
      <:pane as |pane Header|>
        {{#if this.selected}}
          {{#let this.selected as |row|}}
            <Header @badge={{badgeOf row.approval}} @tone={{toneOf row.approval}} @tabs={{tabs row.approval}} @tab={{@controller.tab}} @onTabChange={{@controller.setTab}}>
              <:title>{{row.text}}</:title>
              <:actions>
                <p class="bd-inspector-sub">
                  Asked by {{row.approval.requestedBy}} · <RelativeTime @iso={{row.approval.requestedAt}} />
                </p>
              </:actions>
              <:tab as |tab|>
                <Change @page={{this}} @approval={{row.approval}} @tab={{tab}} />
                <DecisionLine @approval={{row.approval}} />
                <Health @health={{this.healthOf row.approval}} />
                <ErrorAlert @error={{this.error}} data-test-error />
                <Decide @page={{this}} @row={{row}} />
              </:tab>
            </Header>
          {{/let}}
        {{else}}
          <Header @title="Approval" />
          <pane.Body><p class="bd-muted" data-test-no-selection>This change does not wait any more.</p></pane.Body>
        {{/if}}
      </:pane>
    </ListInspector>
  </template>
}
