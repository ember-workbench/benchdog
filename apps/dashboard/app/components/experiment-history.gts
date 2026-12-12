import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import type Owner from '@ember/owner'
import { service } from '@ember/service'
import { waitForPromise } from '@ember/test-waiters'
import { Alert } from '@ember-joinery/ember'
import type { Experiment, ObserveAuditEntry } from '@benchdog-ts/core'

import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'
import RelativeTime from './relative-time.gts'

const statusOf = (entry: ObserveAuditEntry) => (entry.after as unknown as Experiment | null)?.status ?? ''

/**
 * The History tab of an experiment (the console workspace PRD, WI-13): the audit entries that
 * changed it, newest first. The list does not have them, so the tab sends one request when it
 * opens (NFR-3).
 */
export default class ExperimentHistory extends Component<{ Args: { experimentKey: string } }> {
  @service declare api: ApiService
  @service declare session: SessionService
  @tracked entries: ObserveAuditEntry[] | null = null
  @tracked error = ''

  constructor(owner: Owner, args: { experimentKey: string }) {
    super(owner, args)
    void waitForPromise(
      this.api.observeAudit(this.session.environment).then(
        entries =>
          (this.entries = entries
            .filter(e => e.action === 'observe.experiment' && (e.after as unknown as Experiment | null)?.key === args.experimentKey)
            .reverse()),
        (e: unknown) => (this.error = e instanceof Error ? e.message : String(e)),
      ),
    )
  }

  <template>
    {{#if this.error}}
      <Alert @variant="destructive" data-test-error as |a|><a.Description>{{this.error}}</a.Description></Alert>
    {{else if this.entries}}
      <ul class="bd-history" data-test-experiment-history>
        {{#each this.entries as |entry|}}
          <li>
            <RelativeTime @iso={{entry.at}} />
            <span class="bd-status-badge" data-tone="off">{{statusOf entry}}</span>
            <span>{{if entry.actor.name entry.actor.name entry.actor.id}}</span>
            {{#if entry.reason}}<span class="bd-muted">{{entry.reason}}</span>{{/if}}
          </li>
        {{else}}
          <li class="bd-muted">No changes in the audit log.</li>
        {{/each}}
      </ul>
    {{else}}
      <p class="bd-muted">Loading the history…</p>
    {{/if}}
  </template>
}
