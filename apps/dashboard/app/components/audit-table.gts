import { Badge, Table } from '@ember-joinery/ember'
import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import type { TOC } from '@ember/component/template-only'
import type { AuditEntry } from '@benchdog-ts/core'

const when = (at: string) => at.replace('T', ' ').replace('Z', ' UTC')
const seqOf = (e: AuditEntry) => String(e.seq)
const isSelected = (selected: string | undefined, e: AuditEntry) => selected === String(e.seq)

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
            <t.Row data-test-entry={{e.seq}} data-selected={{if (isSelected @selected e) "true"}}>
              {{#if @route}}
                <t.Cell><LinkTo @route={{@route}} @query={{hash sel=(seqOf e)}} aria-label="Entry {{e.seq}}">{{e.seq}}</LinkTo></t.Cell>
              {{else}}
                <t.Cell class="bd-muted">{{e.seq}}</t.Cell>
              {{/if}}
              <t.Cell class="bd-muted">{{when e.at}}</t.Cell>
              <t.Cell>{{if e.actor.name e.actor.name e.actor.id}}</t.Cell>
              <t.Cell><Badge @variant="secondary">{{e.action}}</Badge></t.Cell>
              {{#if @showFlag}}<t.Cell class="bd-mono">{{e.flag}}{{e.segment}}</t.Cell>{{/if}}
              <t.Cell class="bd-wrap">{{e.reason}}</t.Cell>
              <t.Cell class="bd-muted">{{e.source}}</t.Cell>
            </t.Row>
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
