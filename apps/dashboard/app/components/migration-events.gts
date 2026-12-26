import type { TOC } from '@ember/component/template-only'
import { Alert, Badge, Table } from '@ember-joinery/ember'
import type { MigrationEvent } from '@benchdog-ts/migrate'

import { phaseLabel, when } from '../migrate.ts'

/** The events, newest first. The API gives them oldest first. */
const newestFirst = (events: MigrationEvent[]) =>
  [...events].reverse().sort((a, b) => Date.parse(b.at) - Date.parse(a.at))

/** `Verifying → Reads ramping`, or the status change of an event that keeps the phase. */
function change(e: MigrationEvent): string {
  if (e.fromPhase === null) return phaseLabel(e.toPhase)
  if (e.fromPhase !== e.toPhase) return `${phaseLabel(e.fromPhase)} → ${phaseLabel(e.toPhase)}`
  return e.fromStatus !== null && e.fromStatus !== e.toStatus
    ? `${phaseLabel(e.toPhase)}: ${e.fromStatus} → ${e.toStatus}`
    : phaseLabel(e.toPhase)
}

const actor = (e: MigrationEvent) => (e.actorKind === 'automation' ? `${e.actorId} (automation)` : e.actorId)

interface Signature {
  Args: { events: MigrationEvent[]; valid: boolean }
}

/** The audit trail of a migration, with a warning when its hash chain is broken. */
const MigrationEvents: TOC<Signature> = <template>
  {{#unless @valid}}
    <Alert @variant="destructive" data-test-audit-invalid as |a|>
      <a.Title>The audit trail is not valid</a.Title>
      <a.Description>An event does not match the hash chain. Someone changed the trail after Benchdog wrote it. Do not trust it.</a.Description>
    </Alert>
  {{/unless}}
  {{#if @events.length}}
    <div class="bd-card bd-table-compact">
      <Table as |t|>
        <t.Header>
          <t.Row>
            <t.Head>When</t.Head>
            <t.Head>Action</t.Head>
            <t.Head>Phase</t.Head>
            <t.Head>Who</t.Head>
            <t.Head>Approved by</t.Head>
            <t.Head>Reason</t.Head>
          </t.Row>
        </t.Header>
        <t.Body>
          {{#each (newestFirst @events) as |e|}}
            <t.Row data-test-event={{e.action}}>
              <t.Cell class="bd-muted" data-at="sub">{{when e.at}}</t.Cell>
              <t.Cell data-at="end"><Badge @variant="secondary">{{e.action}}</Badge></t.Cell>
              <t.Cell class="bd-wrap" data-at="title">{{change e}}</t.Cell>
              <t.Cell data-at="meta">{{actor e}}</t.Cell>
              <t.Cell data-at="more" data-label="Approved by">{{if e.approvedBy e.approvedBy "–"}}</t.Cell>
              <t.Cell class="bd-wrap" data-at="more" data-label="Reason">{{if e.reason e.reason "–"}}</t.Cell>
            </t.Row>
          {{/each}}
        </t.Body>
      </Table>
    </div>
  {{else}}
    <div class="bd-card bd-empty-state">
      <p class="bd-empty">No events yet.</p>
    </div>
  {{/if}}
</template>

export default MigrationEvents
