import type { TOC } from '@ember/component/template-only'
import { htmlSafe } from '@ember/template'
import { Badge, Table } from '@ember-joinery/ember'
import type { TableParts } from '@ember-joinery/ember'
import type { MigrationJob } from '@benchdog-ts/migrate'

import { number, percentOf, rowsText } from '../migrate.ts'

const rows = (job: MigrationJob) => rowsText(job.rowsDone, job.rowsTotal)
const percent = (job: MigrationJob) => percentOf(job.rowsDone, job.rowsTotal)
const bar = (job: MigrationJob) => htmlSafe(`width: ${percent(job)}%`)
const variant = (job: MigrationJob) => (job.status === 'failed' ? 'destructive' : 'secondary')

const JobRow: TOC<{ Args: { table: TableParts; job: MigrationJob } }> = <template>
  <@table.Row data-test-job={{@job.id}}>
    <@table.Cell class="bd-muted" data-at="title">{{@job.id}}</@table.Cell>
    <@table.Cell data-at="end"><Badge @variant={{variant @job}} data-test-job-status>{{@job.status}}</Badge></@table.Cell>
    <@table.Cell data-at="meta">
      <span class="bd-progress-text" data-test-job-rows>{{rows @job}}</span>
      {{#if @job.rowsTotal}}
        <span
          class="bd-progress"
          role="progressbar"
          aria-label="Rows of job {{@job.id}}"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuenow={{percent @job}}
          data-failed={{if (isFailed @job) "true"}}
        ><span style={{bar @job}}></span></span>
      {{/if}}
    </@table.Cell>
    <@table.Cell>{{number @job.batchSize}}</@table.Cell>
    <@table.Cell>{{@job.attempts}}</@table.Cell>
    <@table.Cell data-at="more" data-label="Slow because" data-test-job-throttle>{{if @job.throttleReason @job.throttleReason "–"}}</@table.Cell>
    <@table.Cell class="bd-wrap bd-mono" data-at="more" data-label="Last error" data-test-job-error>{{if @job.lastError @job.lastError "–"}}</@table.Cell>
  </@table.Row>
</template>

/** The backfill jobs of a migration, with the progress of each. */
const MigrationJobs: TOC<{ Args: { jobs: MigrationJob[] } }> = <template>
  {{#if @jobs.length}}
    <div class="bd-card bd-table-compact">
      <Table as |t|>
        <t.Header>
          <t.Row>
            <t.Head>Job</t.Head>
            <t.Head>Status</t.Head>
            <t.Head>Rows</t.Head>
            <t.Head>Batch size</t.Head>
            <t.Head>Attempts</t.Head>
            <t.Head>Slow because</t.Head>
            <t.Head>Last error</t.Head>
          </t.Row>
        </t.Header>
        <t.Body>
          {{#each @jobs as |job|}}
            <JobRow @table={{t}} @job={{job}} />
          {{/each}}
        </t.Body>
      </Table>
    </div>
  {{else}}
    <div class="bd-card bd-empty-state">
      <p class="bd-empty" data-test-no-jobs>No backfill job yet.</p>
    </div>
  {{/if}}
</template>

function isFailed(job: MigrationJob): boolean {
  return job.status === 'failed'
}

export default MigrationJobs
