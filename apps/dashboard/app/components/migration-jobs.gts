import type { TOC } from '@ember/component/template-only'
import { htmlSafe } from '@ember/template'
import { Badge, Table } from '@ember-joinery/ember'
import type { MigrationJob } from '@benchdog-ts/migrate'

import { number, percentOf, rowsText } from '../migrate.ts'

const rows = (job: MigrationJob) => rowsText(job.rowsDone, job.rowsTotal)
const percent = (job: MigrationJob) => percentOf(job.rowsDone, job.rowsTotal)
const bar = (job: MigrationJob) => htmlSafe(`width: ${percent(job)}%`)
const variant = (job: MigrationJob) => (job.status === 'failed' ? 'destructive' : 'secondary')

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
            <t.Row data-test-job={{job.id}}>
              <t.Cell class="bd-muted">{{job.id}}</t.Cell>
              <t.Cell><Badge @variant={{variant job}} data-test-job-status>{{job.status}}</Badge></t.Cell>
              <t.Cell>
                <span class="bd-progress-text" data-test-job-rows>{{rows job}}</span>
                {{#if job.rowsTotal}}
                  <span
                    class="bd-progress"
                    role="progressbar"
                    aria-label="Rows of job {{job.id}}"
                    aria-valuemin="0"
                    aria-valuemax="100"
                    aria-valuenow={{percent job}}
                    data-failed={{if (isFailed job) "true"}}
                  ><b style={{bar job}}></b></span>
                {{/if}}
              </t.Cell>
              <t.Cell>{{number job.batchSize}}</t.Cell>
              <t.Cell>{{job.attempts}}</t.Cell>
              <t.Cell data-test-job-throttle>{{if job.throttleReason job.throttleReason "–"}}</t.Cell>
              <t.Cell class="bd-wrap bd-mono" data-test-job-error>{{if job.lastError job.lastError "–"}}</t.Cell>
            </t.Row>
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
