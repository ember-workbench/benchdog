import Route from '@ember/routing/route'
import { service } from '@ember/service'

import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

export default class IssuesRoute extends Route {
  @service declare api: ApiService
  @service declare session: SessionService

  /**
   * The issues of the last 14 days (the retention of the logs), in each state: the page filters
   * them in the browser (FR-12 of the console workspace PRD). Each issue has the error records of
   * the last 24 hours, for the sparkline (FR-5 of the console API data PRD). The audit log gives
   * the suspect changes.
   */
  async model() {
    const env = this.session.environment
    const [issues, audit] = await Promise.all([
      this.api.issues(env, undefined, true),
      // The Suspect change column and card (FR-7): one request for the page, so that a selection
      // sends none (NFR-3). `null` when the request fails: the page then says "Not known".
      // shortcut: the last 500 entries only, as on the Flags page; an older change is not found.
      this.api.audit(env, { limit: 500 }).catch(() => null),
    ])
    return { issues, entries: audit?.entries ?? null }
  }
}
