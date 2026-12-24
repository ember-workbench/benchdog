import Route from '@ember/routing/route'
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'
import type Transition from '@ember/routing/transition'
import type { Approval } from '@benchdog-ts/core'

import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

export default class ApprovalsRoute extends Route {
  @service declare api: ApiService
  @service declare session: SessionService
  @service declare router: RouterService

  async model() {
    const env = this.session.environment
    // The flags and the segments of today, for the diff of each change.
    // The decided requests fill the Approved and Rejected chips (console API data PRD, FR-7).
    // The health of a flag change (FR-8) reads the environment that promotes into this one, as
    // the change was tried there first; with none, this environment.
    const from = this.session.environments.find(e => e.promotesTo === env)?.name ?? env
    const [approvals, decided, { set }, audit, issues] = await Promise.all([
      this.api.approvals(env),
      this.api.approvals(env, 'decided'),
      this.api.flagSet(env),
      // One request each for the page: a selection sends none (NFR-3). `null` when a request
      // fails: the health box then says "Not known".
      this.api.audit(from, { limit: 500 }).catch(() => null),
      this.session.observe ? this.api.issues(from).catch(() => null) : [],
    ])
    return {
      approvals,
      decided,
      set,
      health: { env: from, entries: audit?.entries ?? null, issues },
    }
  }

  /**
   * The approvals are a queue: with no selection, the first change opens in the inspector, with
   * its reason field and its decision. After a decision, the next change opens.
   */
  redirect({ approvals }: { approvals: Approval[] }, transition: Transition) {
    const first = approvals[0]
    if (first && !transition.to?.queryParams['sel'])
      void this.router.replaceWith('approvals', { queryParams: { sel: first.id } })
  }
}
