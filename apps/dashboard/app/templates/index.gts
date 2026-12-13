import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import { on } from '@ember/modifier'
import { fn, hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import type RouterService from '@ember/routing/router-service'
import { Alert, Badge, Button, Input, buttonClasses } from '@ember-joinery/ember'
import type { Approval, AuditEntry, Flag, FlagUsage } from '@benchdog-ts/core'

import { describe, subjectOf } from '../approval-diff.ts'
import FlagExposures from '../components/flag-exposures.gts'
import FlagList, { AUDIT_UNKNOWN, RolloutBar, ago } from '../components/flag-list.gts'
import RelativeTime from '../components/relative-time.gts'
import KeyHints, { LIST_KEYS } from '../components/key-hints.gts'
import ListInspector from '../components/list-inspector.gts'
import PageToolbar from '../components/page-toolbar.gts'
import QueryBar from '../components/query-bar.gts'
import TargetingEditor from '../components/targeting-editor.gts'
import type IndexController from '../controllers/index.ts'
import { shortRules, summarize, whoGetsIt } from '../summary.ts'
import { RELATED_UNKNOWN, eventCount, lastChange, minutesAfter, suspectIssues } from '../suspect-changes.ts'
import type ApiService from '../services/api.ts'
import type { Exposures, Issue } from '../services/api.ts'
import type SessionService from '../services/session.ts'

export interface FlagsModel {
  flags: Flag[]
  usage: Record<string, FlagUsage>
  segments: string[]
  entries: AuditEntry[]
  approvals: Approval[]
  /** The issues of Observe, for "Related in Observe". `[]` with no Observe, `null` after a failure. */
  issues: Issue[] | null
  /** `false` when the audit log could not be read. */
  auditRead: boolean
  /** Exposures 24 h, or `null` with no Observe store (WI-1 of the console API data PRD). */
  exposures: Exposures | null
  /** The start of the first hour of `exposures`, in Unix seconds. */
  exposureStart: number
}

const keys = (flags: Flag[]) => flags.map(f => f.key)
const find = (flags: Flag[], key: string) => flags.find(f => f.key === key)
const usageOf = (usage: Record<string, FlagUsage>, key: string) => usage[key]
// The pane only reads the rules. The flag page saves them.
const noSave = () => Promise.resolve()
const eq = (a: unknown, b: unknown) => a === b
const isNull = (value: unknown) => value === null
// With no audit log, the History tab gives no count: 0 would not be true (NFR-5).
// The Usage tab needs the exposures: with no Observe store, the pane has no tab (NFR-1).
const tabs = (changes: number, known: boolean, usage: boolean) => [
  { id: 'overview', label: 'Overview' },
  { id: 'targeting', label: 'Targeting' },
  ...(usage ? [{ id: 'usage', label: 'Usage' }] : []),
  { id: 'history', label: known ? `History · ${changes}` : 'History' },
]
const has = (value: unknown) => Boolean(value)

/**
 * The flags, with the selected flag in the inspector (the console workspace PRD, FR-1 to FR-3,
 * FR-12). The chips and the query filter the flags in the browser. The pane uses the data of the
 * list (NFR-3). The flag page edits the flag.
 */
export default class FlagsPage extends Component<{ Args: { model: FlagsModel; controller: IndexController } }> {
  @service declare api: ApiService
  @service declare session: SessionService
  @service declare router: RouterService
  @tracked reason = ''
  @tracked error = ''

  /** The changes of a flag in the audit log, newest first. */
  historyOf = (key: string) => this.args.model.entries.filter(e => e.flag === key)

  /** The changes of a flag that wait in Approvals, with what the user can do with each. */
  pendingOf = (key: string) => {
    const me = this.session.me?.user.id
    const approver = this.session.can('approver')
    return this.args.model.approvals
      .filter(a => a.change.kind.endsWith('Flag') && subjectOf(a.change) === key)
      .map(approval => ({
        approval,
        text: describe(approval.change),
        own: approval.requestedBy === me,
        canDecide: approver && approval.requestedBy !== me,
      }))
  }

  /**
   * The issues first seen in the 60 minutes after the last change of a flag (FR-7), with the
   * minutes from that change. `null` when the issues or the audit log could not be read.
   */
  relatedOf = (key: string) => {
    const { entries, issues, auditRead } = this.args.model
    if (!issues || !auditRead) return null
    const last = lastChange(key, entries)
    if (!last) return []
    return suspectIssues(key, entries, issues).map(issue => ({
      issue,
      minutes: minutesAfter(last, issue),
    }))
  }

  setReason = (value: string) => (this.reason = value)

  /** Approves a pending change from the inspector. The API needs a reason, as on Approvals. */
  approve = async (id: string) => {
    this.error = ''
    if (!this.reason.trim()) {
      this.error = 'Say why, in the reason field.'
      return
    }
    try {
      await this.api.decide(this.session.environment, id, 'approve', this.reason)
      this.reason = ''
      await this.router.refresh()
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  get sub() {
    return `${this.args.model.flags.length} in ${this.session.environment}`
  }

  buttonClass = buttonClasses({})

  <template>
    <ListInspector
      @label="Flag"
      @selected={{@controller.sel}}
      @ids={{keys @controller.flags}}
      @onSelect={{@controller.select}}
      @onClose={{@controller.close}}
      @onOpen={{@controller.open}}
    >
      <:list>
        <PageToolbar @title="Flags" @sub={{this.sub}}>
          {{#if this.session.canWrite}}
            <LinkTo @route="new-flag" class={{this.buttonClass}} data-test-new-flag>
              <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12" /></svg>
              New flag
            </LinkTo>
          {{/if}}
        </PageToolbar>
        <QueryBar
          @label="Search flags"
          @placeholder="Search flags, tags or owners"
          @query={{@controller.q}}
          @onQuery={{@controller.setQuery}}
          @chips={{@controller.chips}}
          @active={{@controller.chip}}
          @onChip={{@controller.setChip}}
          data-test-search
        />
        {{#if @controller.flags.length}}
          <FlagList
            @flags={{@controller.flags}}
            @usage={{@model.usage}}
            @exposures={{@model.exposures}}
            @changed={{@controller.changed}}
            @pending={{@controller.pending}}
            @selected={{@controller.sel}}
            @onSelect={{@controller.select}}
          />
        {{else}}
          <div class="bd-card bd-empty-state">
            <svg class="bd-empty-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M4 17V3m0 1h9l-1.5 3L13 10H4" /></svg>
            <p class="bd-empty" data-test-empty>
              {{#if @controller.q}}No flag matches "{{@controller.q}}".{{else if @controller.chip}}No flag is in this filter.{{else}}No flags in {{this.session.environment}} yet.{{/if}}
            </p>
            {{#if @controller.q}}
              <p class="bd-empty-hint">Try another key, tag or owner.</p>
            {{else if @controller.chip}}
              <p class="bd-empty-hint">Turn off the chip to see each flag.</p>
            {{else if this.session.canWrite}}
              <p class="bd-empty-hint">Create a flag, then turn it on for the people who need it.</p>
              <LinkTo @route="new-flag" class={{this.buttonClass}}>New flag</LinkTo>
            {{/if}}
          </div>
        {{/if}}
        <KeyHints @keys={{LIST_KEYS}} />
      </:list>
      <:pane as |pane Header|>
        {{#let (find @model.flags @controller.sel) as |flag|}}
          {{#if flag}}
            {{#let (summarize flag) (this.historyOf flag.key) as |summary history|}}
              <Header
                @badge={{summary.text}}
                @tone={{summary.tone}}
                @tabs={{tabs history.length @model.auditRead (has @model.exposures)}}
                @tab={{@controller.tab}}
                @onTabChange={{@controller.setTab}}
              >
                <:title><span class="bd-mono">{{flag.key}}</span></:title>
                <:actions>
                  <p class="bd-inspector-sub" data-test-flag-about>
                    {{if flag.type flag.type "boolean"}}{{#if flag.owner}} · owner {{flag.owner}}{{/if}}
                  </p>
                </:actions>
                <:tab as |tab|>
                  {{#if (eq tab "usage")}}
                    {{#if @model.exposures}}
                      <FlagExposures
                        @flagKey={{flag.key}}
                        @exposures={{@model.exposures}}
                        @start={{@model.exposureStart}}
                        @history={{history}}
                      />
                    {{/if}}
                  {{else if (eq tab "targeting")}}
                    <TargetingEditor @flag={{flag}} @segments={{@model.segments}} @readonly={{true}} @onSave={{noSave}} />
                  {{else if (eq tab "history")}}
                    {{#unless @model.auditRead}}
                      <p class="bd-muted" title={{AUDIT_UNKNOWN}} data-test-history-unknown>Not known</p>
                    {{else}}
                      <ol class="bd-change-history" data-test-flag-history>
                        {{#each history as |e|}}
                          <li>
                            <strong>{{e.action}}</strong>
                            <span class="bd-muted">{{if e.actor.name e.actor.name e.actor.id}} · <RelativeTime @iso={{e.at}} />{{#if e.reason}} · “{{e.reason}}”{{/if}}</span>
                          </li>
                        {{else}}
                          <li class="bd-muted">No changes in the audit log.</li>
                        {{/each}}
                      </ol>
                    {{/unless}}
                    <LinkTo @route="audit">All changes in the audit log</LinkTo>
                  {{else}}
                    {{#each (this.pendingOf flag.key) as |row|}}
                      <section class="bd-callout" aria-label="Pending change" data-test-pending-change>
                        <p class="bd-callout-title">
                          <strong>Pending: {{row.text}}</strong>
                          <span class="bd-muted">by {{row.approval.requestedBy}} · <RelativeTime @iso={{row.approval.requestedAt}} /></span>
                        </p>
                        <p>“{{row.approval.reason}}”</p>
                        {{#if row.canDecide}}
                          <Input
                            aria-label="Reason for the decision"
                            placeholder="Reason for your decision"
                            data-test-pending-reason
                            @value={{this.reason}}
                            @onValueChange={{this.setReason}}
                          />
                          {{#if this.error}}<Alert @variant="destructive" data-test-error as |a|><a.Description>{{this.error}}</a.Description></Alert>{{/if}}
                        {{else if row.own}}
                          <p class="bd-muted">Another person must decide your request.</p>
                        {{else}}
                          <p class="bd-muted">A person with the approver role must decide.</p>
                        {{/if}}
                        <div class="bd-actions">
                          {{#if row.canDecide}}
                            <Button @size="sm" {{on "click" (fn this.approve row.approval.id)}}>Approve</Button>
                          {{/if}}
                          <LinkTo @route="approvals" @query={{hash sel=row.approval.id}} class="bd-button-link">Review the diff</LinkTo>
                        </div>
                      </section>
                    {{/each}}
                    <section aria-labelledby="bd-serving-title">
                      <h3 class="bd-eyebrow" id="bd-serving-title">Serving now</h3>
                      <div class="bd-serving" data-test-serving-now><RolloutBar @flag={{flag}} @legend={{true}} /></div>
                    </section>
                    {{#let (shortRules flag) as |rules|}}
                      {{#if rules.length}}
                        <section aria-labelledby="bd-rules-title">
                          <h3 class="bd-eyebrow bd-eyebrow-row" id="bd-rules-title">
                            Rules
                            <LinkTo @route="flag" @model={{flag.key}} aria-label="Edit the rules of {{flag.key}}">Edit</LinkTo>
                          </h3>
                          <pre class="bd-short-rules" data-test-short-rules>{{#each rules as |line i|}}{{if i "\n"}}{{line}}{{/each}}</pre>
                        </section>
                      {{/if}}
                    {{/let}}
                    {{#let (this.relatedOf flag.key) as |related|}}
                      {{#if (isNull related)}}
                        <section aria-labelledby="bd-related-title" data-test-related-unknown>
                          <h3 class="bd-eyebrow" id="bd-related-title">Related in Observe</h3>
                          <p><span class="bd-muted" title={{RELATED_UNKNOWN}}>Not known</span></p>
                        </section>
                      {{/if}}
                      {{#if related.length}}
                        <section aria-labelledby="bd-related-title" data-test-related-issues>
                          <h3 class="bd-eyebrow" id="bd-related-title">Related in Observe</h3>
                          {{#each related as |r|}}
                            <div class="bd-related-issue">
                              <p class="bd-callout-title">
                                <span class="bd-pill bd-dot-pill" data-tone="off">{{r.issue.state}}</span>
                                <LinkTo @route="issues" @query={{hash sel=r.issue.fingerprint}} class="bd-related-link"><span class="bd-mono">{{r.issue.type}}</span> {{r.issue.message}}</LinkTo>
                              </p>
                              <p class="bd-muted">First seen {{r.minutes}} min after the last change · {{eventCount r.issue.count}}</p>
                            </div>
                          {{/each}}
                        </section>
                      {{/if}}
                    {{/let}}
                    <section aria-labelledby="bd-who-title">
                      <h3 class="bd-eyebrow" id="bd-who-title">Who gets it</h3>
                      <ul class="bd-who-lines" data-test-flag-who>
                        {{#each (whoGetsIt flag) as |line|}}
                          <li class={{if line.muted "bd-muted"}}><strong>{{line.lead}}</strong> {{line.text}}</li>
                        {{/each}}
                      </ul>
                    </section>
                    {{#let (usageOf @model.usage flag.key) as |usage|}}
                      <dl class="bd-kv">
                        <dt>Type</dt><dd data-test-flag-type>{{if flag.type flag.type "boolean"}}</dd>
                        <dt>Owner</dt><dd data-test-flag-owner>{{flag.owner}}</dd>
                        <dt>Tags</dt><dd data-test-flag-tags>{{#each flag.tags as |tag|}}<Badge @variant="outline">{{tag}}</Badge> {{/each}}</dd>
                        <dt>Last used</dt>
                        <dd>
                          <span data-test-flag-last-used>{{ago usage.lastEvaluatedAt}}</span>
                          {{#if usage.stale}}<Badge @variant="outline" title={{usage.staleReason}}>Stale</Badge>{{/if}}
                        </dd>
                      </dl>
                    {{/let}}
                  {{/if}}
                </:tab>
              </Header>
            {{/let}}
          {{else}}
            <Header @title="Flag" />
            <pane.Body><p class="bd-muted" data-test-no-selection>This flag is not in the list.</p></pane.Body>
          {{/if}}
        {{/let}}
      </:pane>
    </ListInspector>
  </template>
}
