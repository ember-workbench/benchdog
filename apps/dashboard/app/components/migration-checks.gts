import type { TOC } from '@ember/component/template-only'
import { Badge, Table } from '@ember-joinery/ember'
import type { MigrationCheck } from '@benchdog-ts/migrate'

import { number, when } from '../migrate.ts'

const KIND = { invariant: 'Invariant', full_diff: 'Full diff' } as const
const kind = (check: MigrationCheck) => KIND[check.kind]
const keys = (check: MigrationCheck) => check.sampleKeys.join(', ') || '–'
const variant = (check: MigrationCheck) => (check.mismatches > 0 ? 'destructive' : 'secondary')

/** The verify checks of a migration, newest first. */
const MigrationChecks: TOC<{ Args: { checks: MigrationCheck[] } }> = <template>
  {{#if @checks.length}}
    <div class="bd-card bd-table-compact">
      <Table as |t|>
        <t.Header>
          <t.Row>
            <t.Head>Kind</t.Head>
            <t.Head>Direction</t.Head>
            <t.Head>Name</t.Head>
            <t.Head>Rows compared</t.Head>
            <t.Head>Mismatches</t.Head>
            <t.Head>Sample keys</t.Head>
            <t.Head>When</t.Head>
          </t.Row>
        </t.Header>
        <t.Body>
          {{#each @checks as |check|}}
            <t.Row data-test-check>
              <t.Cell data-at="title">{{kind check}}</t.Cell>
              <t.Cell data-at="meta">{{check.direction}}</t.Cell>
              <t.Cell class="bd-wrap bd-mono" data-at="more" data-label="Name">{{if check.name check.name "–"}}</t.Cell>
              <t.Cell data-at="more" data-label="Rows compared">{{number check.rowsCompared}}</t.Cell>
              <t.Cell data-at="end"><Badge @variant={{variant check}} data-test-mismatches>{{number check.mismatches}}</Badge></t.Cell>
              <t.Cell class="bd-wrap bd-mono" data-at="more" data-label="Sample keys">{{keys check}}</t.Cell>
              <t.Cell class="bd-muted" data-at="sub">{{when check.ranAt}}</t.Cell>
            </t.Row>
          {{/each}}
        </t.Body>
      </Table>
    </div>
  {{else}}
    <div class="bd-card bd-empty-state">
      <p class="bd-empty" data-test-no-checks>No check ran yet.</p>
    </div>
  {{/if}}
</template>

export default MigrationChecks
