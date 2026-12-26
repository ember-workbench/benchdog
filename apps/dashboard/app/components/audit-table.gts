import { Badge, Table } from '@ember-joinery/ember'
import type { TableParts } from '@ember-joinery/ember'
import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import type { TOC } from '@ember/component/template-only'
import type { AuditEntry } from '@benchdog-ts/core'

const when = (at: string) => at.replace('T', ' ').replace('Z', ' UTC')
const seqOf = (e: AuditEntry) => String(e.seq)
const isSelected = (selected: string | undefined, e: AuditEntry) => selected === String(e.seq)

const EntryRow: TOC<{
  Args: {
    table: TableParts
    entry: AuditEntry
    showFlag: boolean | undefined
    route: string | undefined
    selected: string | undefined
  }
}> = <template>
  <@table.Row data-test-entry={{@entry.seq}} data-selected={{if (isSelected @selected @entry) "true"}}>
    {{#if @route}}
      <@table.Cell><LinkTo @route={{@route}} @query={{hash sel=(seqOf @entry)}} aria-label="Entry {{@entry.seq}}">{{@entry.seq}}</LinkTo></@table.Cell>
    {{else}}
      <@table.Cell class="bd-muted">{{@entry.seq}}</@table.Cell>
    {{/if}}
    <@table.Cell class="bd-muted" data-at="sub">{{when @entry.at}}</@table.Cell>
    <@table.Cell data-at="meta">{{if @entry.actor.name @entry.actor.name @entry.actor.id}}</@table.Cell>
    <@table.Cell data-at="end"><Badge @variant="secondary">{{@entry.action}}</Badge></@table.Cell>
    {{#if @showFlag}}<@table.Cell class="bd-mono">{{@entry.flag}}{{@entry.segment}}</@table.Cell>{{/if}}
    <@table.Cell class="bd-wrap" data-at="title">{{@entry.reason}}</@table.Cell>
    <@table.Cell class="bd-muted">{{@entry.source}}</@table.Cell>
  </@table.Row>
</template>

/**
 * The audit entries, newest first. With `@route`, the number of each entry is a link that
 * selects it on that page (`?sel=<seq>`, the console workspace PRD, FR-1).
 */
const AuditTable: TOC<{
  Args: { entries: AuditEntry[]; showFlag?: boolean; route?: string; selected?: string }
}> = <template>
  {{#if @entries.length}}
    <div class="bd-card">
      <Table as |t|>
        <t.Header>
          <t.Row>
            <t.Head>#</t.Head>
            <t.Head>When</t.Head>
            <t.Head>Who</t.Head>
            <t.Head>Action</t.Head>
            {{#if @showFlag}}<t.Head>Flag</t.Head>{{/if}}
            <t.Head>Reason</t.Head>
            <t.Head>Source</t.Head>
          </t.Row>
        </t.Header>
        <t.Body>
          {{#each @entries as |e|}}
            <EntryRow
              @table={{t}}
              @entry={{e}}
              @showFlag={{@showFlag}}
              @route={{@route}}
              @selected={{@selected}}
            />
          {{/each}}
        </t.Body>
      </Table>
    </div>
  {{else}}
    <div class="bd-card bd-empty-state">
      <p class="bd-empty">No changes yet.</p>
    </div>
  {{/if}}
</template>

export default AuditTable
