import Route from '@ember/routing/route'
import { service } from '@ember/service'

import type ApiService from '../services/api.ts'
import type { ExperimentResults } from '../services/api.ts'
import type SessionService from '../services/session.ts'

/**
 * The most experiments that get their results with the list.
 * shortcut: one results request for each experiment, so the list stops at 20. Upgrade to a list
 * endpoint with the lift when an environment has more experiments.
 */
const MAX_RESULTS = 20

export default class ExperimentsRoute extends Route {
  @service declare api: ApiService
  @service declare session: SessionService

  /**
   * `experiments` is `null` when the backend has no Observe config store. `results` has the
   * results of each experiment that is not a draft, for "Lift so far" and the status badge (the
   * console workspace PRD, WI-13), so a selection sends no request (NFR-3). A failed request
   * gives no entry: the row shows `—`.
   */
  async model() {
    const env = this.session.environment
    const config = await this.api.observeConfig(env)
    const results: Record<string, ExperimentResults> = {}
    const experiments = config ? config.experiments : null
    const live = (experiments ?? []).filter(e => e.status !== 'draft')
    if (live.length <= MAX_RESULTS) {
      const settled = await Promise.allSettled(
        live.map(e => this.api.experimentResults(env, e.key)),
      )
      settled.forEach((s, i) => {
        if (s.status === 'fulfilled') results[live[i]!.key] = s.value
      })
    }
    return { experiments, results }
  }
}
