import type { TOC } from '@ember/component/template-only'
import { hash } from '@ember/helper'
import { on } from '@ember/modifier'
import { LinkTo } from '@ember/routing'
import { Alert, Button } from '@ember-joinery/ember'
import type { AuditEntry, ChainResult } from '@benchdog-ts/core'

import KeyHints from '../components/key-hints.gts'
import ListInspector from '../components/list-inspector.gts'
import PageToolbar from '../components/page-toolbar.gts'
import QueryBar from '../components/query-bar.gts'
import RelativeTime from '../components/relative-time.gts'
import type AuditController from '../controllers/audit.ts'
import { SELECT_KEYS, auditDiff } from '../trust.ts'

const problem = (v: ChainResult) => (v.valid ? '' : `Entry ${v.seq}: ${v.error}.`)
const ids = (entries: AuditEntry[]) => entries.map(e => String(e.seq))
const find = (entries: AuditEntry[], seq: string) => entries.find(e => String(e.seq) === seq)
const seqOf = (e: AuditEntry) => String(e.seq)
const eq = (a: unknown, b: unknown) => a === b
const who = (e: AuditEntry) => e.actor.name ?? e.actor.id
const diff = (e: AuditEntry) => auditDiff(e.before, e.after)

/** The tone of the badge of an action, as on the board: a change, an approval, or a removal. */
const tone = (action: string) =>
  /\.(delete|kill|reject)$/.test(action)
    ? 'error'
    : action.startsWith('approval.')
      ? 'on'
      : /\.(update|promote)$/.test(action)
        ? 'roll'
        : 'off'

const EntryTable: TOC<{ Args: { controller: AuditController } }> = <template>
  <table class="bd-trust-table">
    <caption class="bd-sr-only">Audit entries</caption>
    <thead><tr><th scope="col">Time</th><th scope="col">Actor</th><th scope="col">Action</th><th scope="col">Object</th><th scope="col">Reason</th></tr></thead>
    <tbody>
      {{#each @controller.entries as |e|}}
        <tr data-test-entry={{e.seq}} data-selected={{if (eq (seqOf e) @controller.sel) "true"}}>
          <td class="bd-mono bd-trust-small" data-at="sub" data-cover><LinkTo @route="audit" @query={{hash sel=(seqOf e)}}><RelativeTime @iso={{e.at}} /><span class="bd-sr-only">, entry {{e.seq}}</span></LinkTo></td>
          <td data-at="meta">{{who e}}</td>
          <td data-at="end"><span class="bd-trust-tag" data-tone={{tone e.action}}>{{e.action}}</span></td>
          <td class="bd-mono bd-trust-small" data-at="title">{{e.flag}}{{e.segment}}</td>
          <td class="bd-muted bd-trust-small">{{e.reason}}</td>
        </tr>
      {{else}}
        <tr><td colspan="5" class="bd-empty">No changes.</td></tr>
      {{/each}}
    </tbody>
  </table>
</template>

const EntryDetail: TOC<{ Args: { entry: AuditEntry } }> = <template>
  <p class="bd-muted bd-trust-small"><RelativeTime @iso={{@entry.at}} /> · {{who @entry}} · via {{@entry.source}} · entry {{@entry.seq}}</p>
  <div class="bd-trust-diff" role="region" aria-label="Diff">
    <div class="bd-trust-diff-head" data-test-audit-object>{{@entry.flag}}{{@entry.segment}}</div>
    {{#each (diff @entry) as |line|}}
      <div class="bd-trust-diff-line" data-sign={{line.sign}} data-test-diff-line>{{line.sign}} {{line.text}}</div>
    {{else}}
      <div class="bd-trust-diff-line bd-muted">No change in the values.</div>
    {{/each}}
  </div>
  <dl class="bd-kv">
    <dt>Reason</dt><dd>{{@entry.reason}}</dd>
    <dt>Hash</dt><dd class="bd-mono bd-wrap">{{@entry.hash}}</dd>
  </dl>
  {{#if @entry.flag}}
    <LinkTo @route="flag" @model={{@entry.flag}} class="bd-button-link">Open the flag page</LinkTo>
  {{/if}}
</template>

/**
 * The audit log as the A-T4 board shows it: the query bar with the kind chips, Export CSV, and the
 * selected entry in the inspector with a before and after diff. The hash chain check stays.
 */
const AuditPage: TOC<{
  Args: { model: { entries: AuditEntry[]; verification: ChainResult }; controller: AuditController }
}> = <template>
  <ListInspector
    @label="Audit entry"
    @selected={{@controller.sel}}
    @ids={{ids @controller.entries}}
    @onSelect={{@controller.select}}
    @onClose={{@controller.close}}
  >
    <:list>
      <PageToolbar @title="Audit log" @sub="every change, in order, with who made it and why">
        <Button @variant="outline" @size="sm" {{on "click" @controller.exportCsv}}>Export CSV</Button>
      </PageToolbar>
      <QueryBar
        @label="Filter the audit log"
        @placeholder="Actor, action, object or reason"
        @query={{@controller.q}}
        @onQuery={{@controller.setQuery}}
        @chips={{@controller.chips}}
        @active={{@controller.kind}}
        @onChip={{@controller.setKind}}
      />
      {{#unless @model.verification.valid}}
        <Alert @variant="destructive" class="bd-trust-chain" data-test-chain="invalid" as |a|>
          <a.Title>The hash chain is broken</a.Title>
          <a.Description>{{problem @model.verification}}</a.Description>
        </Alert>
      {{/unless}}
      <EntryTable @controller={{@controller}} />
      {{#if @model.verification.valid}}
        <p class="bd-muted bd-trust-small bd-trust-chain" data-test-chain="valid">The hash chain is valid: no entry changed after it was written.</p>
      {{/if}}
      <KeyHints @keys={{SELECT_KEYS}} />
    </:list>
    <:pane as |pane Header|>
      {{#let (find @model.entries @controller.sel) as |entry|}}
        {{#if entry}}
          <Header>
            <:title><span class="bd-mono">{{entry.action}}</span></:title>
          </Header>
          <pane.Body class="bd-inspector-body bd-trust-inspector">
            <EntryDetail @entry={{entry}} />
          </pane.Body>
        {{else}}
          <Header @title="Audit entry" />
          <pane.Body><p class="bd-muted" data-test-no-selection>This entry is not in the list.</p></pane.Body>
        {{/if}}
      {{/let}}
    </:pane>
  </ListInspector>
</template>

export default AuditPage
