import Route from '@ember/routing/route'
import { service } from '@ember/service'

import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

export default class SubjectsRoute extends Route {
  @service declare api: ApiService
  @service declare session: SessionService

  /**
   * The data requests of the environment, newest first (FR-8 of the console API data PRD). With no
   * Observe store, or when the audit log cannot be read, `requests` is `null`: the page then has
   * no list (NFR-1).
   */
  async model() {
    const env = this.session.environment
    const requests = this.session.observe
      ? await this.api.dataRequests(env).catch(() => null)
      : null
    return { requests }
  }
}
