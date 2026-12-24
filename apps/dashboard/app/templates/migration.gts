import Component from '@glimmer/component'
import { array } from '@ember/helper'
import { service } from '@ember/service'
import { LinkTo } from '@ember/routing'
import type RouterService from '@ember/routing/router-service'
import { Badge } from '@ember-joinery/ember'
import type { MigrationDetail } from '@benchdog-ts/migrate'

import MigrationChecks from '../components/migration-checks.gts'
import MigrationEvents from '../components/migration-events.gts'
import MigrationFacts from '../components/migration-facts.gts'
import MigrationJobs from '../components/migration-jobs.gts'
import MigrationNext from '../components/migration-next.gts'
import MigrationPhaseTrack from '../components/migration-phase-track.gts'
import MigrationStatus from '../components/migration-status.gts'
import { behaviourText, phaseLabel } from '../migrate.ts'

const SHAPE = {
  same_table: 'Same table',
  move_field: 'Move a field',
  table_rewrite: 'Table rewrite',
  cross_store: 'Cross store',
} as const

const columns = (side: { table: string; columns: string[] }) =>
  side.columns.map(column => `${side.table}.${column}`).join(', ')

export default class MigrationPage extends Component<{ Args: { model: MigrationDetail } }> {
  @service declare router: RouterService

  get shape() {
    return SHAPE[this.args.model.shape]
  }

  get behaviour() {
    return behaviourText(this.args.model.behaviour)
  }

  get shortHash() {
    return this.args.model.planHash.slice(0, 12)
  }

  /** After an action: the route loads again, so the page and the sidebar count show the new state. */
  refresh = () => void this.router.refresh()

  <template>
    <LinkTo class="bd-back" @route="migrations">
      <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M12 15 7 10l5-5" /></svg>
      Migrations
    </LinkTo>
    <div class="bd-page-header">
      <div>
        <h1 class="bd-mono" data-test-migration-id>{{@model.id}}</h1>
        <p class="bd-subtitle">
          <Badge @variant="secondary" data-test-phase>{{phaseLabel @model.phase}}</Badge>
          <MigrationStatus @status={{@model.status}} />
          <span aria-hidden="true">·</span>
          <span data-test-owner>owner: {{@model.owner}}</span>
        </p>
      </div>
    </div>

    <div class="bd-card bd-card-padded">
      <MigrationPhaseTrack @phase={{@model.phase}} @status={{@model.status}} @events={{@model.events}} />
    </div>

    <div class="bd-migration-grid">
      {{! A new form for each migration, so a reason or a rollback question does not go to another one. }}
      {{#each (array @model.id) key="@identity"}}
        <MigrationNext @migration={{@model}} @onChanged={{this.refresh}} />
      {{/each}}

      <section class="bd-card" aria-label="Plan" data-test-plan>
        <div class="bd-card-head"><h2>Plan</h2></div>
        <div class="bd-card-part">
          <dl class="bd-plan">
            <dt class="bd-muted">Table</dt>
            <dd class="bd-mono" data-test-table>{{@model.table}}</dd>
            <dt class="bd-muted">Columns</dt>
            <dd class="bd-mono" data-test-columns><span>{{columns @model.source}}</span> <span>→ {{columns @model.target}}</span></dd>
            <dt class="bd-muted">Shape</dt>
            <dd>{{this.shape}}</dd>
            <dt class="bd-muted">Flag</dt>
            <dd class="bd-mono" data-test-flag>{{@model.flag}}</dd>
            <dt class="bd-muted">Deadline</dt>
            <dd data-test-deadline>{{if @model.deadline @model.deadline "No deadline"}}</dd>
            <dt class="bd-muted">Plan hash</dt>
            <dd class="bd-mono" title={{@model.planHash}} data-test-plan-hash>{{this.shortHash}}</dd>
          </dl>
        </div>
        <div class="bd-card-part" data-test-behaviour>
          <p class="bd-part-title">What the app does now</p>
          {{#each this.behaviour as |sentence|}}
            <p class="bd-behaviour">{{sentence}}</p>
          {{/each}}
        </div>
      </section>
    </div>

    <section class="bd-section" data-test-jobs>
      <div class="bd-section-header"><h2>Backfill jobs</h2></div>
      <MigrationJobs @jobs={{@model.jobs}} />
    </section>

    <section class="bd-section" data-test-checks>
      <div class="bd-section-header"><h2>Checks</h2></div>
      <MigrationChecks @checks={{@model.checks}} />
    </section>

    <section class="bd-section">
      <div class="bd-section-header"><h2>Facts</h2></div>
      <MigrationFacts @facts={{@model.facts}} />
    </section>

    <section class="bd-section" data-test-events>
      <div class="bd-section-header"><h2>Audit trail</h2></div>
      <MigrationEvents @events={{@model.events}} @valid={{@model.auditValid}} />
    </section>
  </template>
}
