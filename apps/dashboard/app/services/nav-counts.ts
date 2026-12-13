import Service, { service } from '@ember/service'
import { tracked } from '@glimmer/tracking'

import { needsAttention } from '../migrate.ts'
import type { NavCounts } from '../navigation.ts'
import type ApiService from './api.ts'
import type SessionService from './session.ts'

/**
 * The counts of the sidebar badges (FR-20), for the current environment: the pending approvals
 * the new issues (open, with no status) and the migrations that need a person. The application loads them after each transition,
 * so a decision or a new environment changes them. A count that the API does not give (no
 * Observe routes, no role) is 0, and shows no badge.
 */
export default class NavCountsService extends Service {
  @service declare api: ApiService
  @service declare session: SessionService

  @tracked counts: NavCounts = { approvals: 0, issues: 0, migrations: 0 }
  /** Does the host have a Migrate runtime (the Migrations pages)? */
  @tracked migrate = false

  #request = 0

  async load(): Promise<void> {
    const request = ++this.#request
    const env = this.session.environment
    if (!env) return
    const [approvals, issues, migrations] = await Promise.all([
      this.api.approvals(env).then(
        list => list.length,
        () => 0,
      ),
      this.session.observe
        ? this.api.issues(env, 'open').then(
            list => list.filter(issue => issue.status === null).length,
            () => 0,
          )
        : 0,
      this.api.migrations().then(
        list => (Array.isArray(list) ? list : null),
        () => null,
      ),
    ])
    // An older request that ends last does not win.
    if (request !== this.#request || this.isDestroying) return
    this.migrate = migrations !== null
    this.counts = {
      approvals,
      issues,
      migrations: (migrations ?? []).filter(needsAttention).length,
    }
  }
}

declare module '@ember/service' {
  interface Registry {
    'nav-counts': NavCountsService
  }
}
