import type { TOC } from '@ember/component/template-only'
import { LinkTo } from '@ember/routing'
import { Badge, Table } from '@ember-joinery/ember'
import type { MigrationSummary } from '@benchdog-ts/migrate'

import MigrationStatus from '../components/migration-status.gts'
import { gatesText, phaseLabel, rowsText } from '../migrate.ts'

const backfill = (m: MigrationSummary) =>
  m.backfill ? rowsText(m.backfill.rowsDone, m.backfill.rowsTotal) : '–'

interface Signature {
  Args: { model: { migrations: MigrationSummary[]; installed: boolean } }
}

const NextPhase: TOC<{ Args: { migration: MigrationSummary } }> = <template>
  {{#if @migration.next}}
    {{phaseLabel @migration.next}}
    <span class="bd-muted">{{gatesText @migration}}</span>
    {{#if @migration.pendingRequest}}
      <Badge @variant="outline" data-test-waits>Waits for approval</Badge>
    {{/if}}
  {{else}}
    <span class="bd-muted">At the end</span>
  {{/if}}
</template>

const MigrationTable: TOC<{ Args: { migrations: MigrationSummary[] } }> = <template>
  <div class="bd-card bd-table-compact">
    <Table as |t|>
      <t.Header>
        <t.Row>
          <t.Head>Migration</t.Head>
          <t.Head>Owner</t.Head>
          <t.Head>Phase</t.Head>
          <t.Head>Status</t.Head>
          <t.Head>Reads</t.Head>
          <t.Head>Backfill</t.Head>
          <t.Head>Next phase</t.Head>
          <t.Head>Deadline</t.Head>
        </t.Row>
      </t.Header>
      <t.Body>
        {{#each @migrations as |m|}}
          <t.Row data-test-migration={{m.id}}>
            <t.Cell class="bd-wrap" data-at="title">
              <LinkTo class="bd-mono" @route="migration" @model={{m.id}} data-test-migration-link>{{m.id}}</LinkTo>
              <span class="bd-muted" data-test-table>Table <span class="bd-mono">{{m.table}}</span></span>
            </t.Cell>
            <t.Cell>{{m.owner}}</t.Cell>
            <t.Cell data-at="meta"><Badge @variant="secondary" data-test-phase>{{phaseLabel m.phase}}</Badge></t.Cell>
            <t.Cell data-at="end"><MigrationStatus @status={{m.status}} /></t.Cell>
            <t.Cell data-test-reads>{{m.readPercent}}%</t.Cell>
            <t.Cell class="bd-wrap" data-test-backfill>
              {{backfill m}}
              {{#if m.backfill.throttleReason}}<span class="bd-muted">Slow: {{m.backfill.throttleReason}}</span>{{/if}}
            </t.Cell>
            <t.Cell class="bd-wrap" data-test-next>
              <NextPhase @migration={{m}} />
            </t.Cell>
            <t.Cell class="bd-muted" data-at="sub">{{if m.deadline m.deadline "–"}}</t.Cell>
          </t.Row>
        {{/each}}
      </t.Body>
    </Table>
  </div>
</template>

const MigrationsPage: TOC<Signature> = <template>
  <div class="bd-page-header">
    <div>
      <h1>Migrations</h1>
      <p class="bd-subtitle">The data migrations of this app, and the phase of each.</p>
    </div>
  </div>
  {{#if @model.migrations.length}}
    <MigrationTable @migrations={{@model.migrations}} />
  {{else if @model.installed}}
    <div class="bd-card bd-empty-state">
      <p class="bd-empty" data-test-empty>This app has no migrations.</p>
      <p class="bd-empty-hint">Write a plan, then run benchdog-migrate plan.</p>
    </div>
  {{else}}
    <div class="bd-card bd-empty-state">
      <p class="bd-empty" data-test-not-installed>Benchdog Migrate is not installed in this app.</p>
      <p class="bd-empty-hint">Add the Benchdog Migrate package to the app to see its migrations here.</p>
    </div>
  {{/if}}
</template>

export default MigrationsPage
