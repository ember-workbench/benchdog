import Route from '@ember/routing/route'
import { service } from '@ember/service'

import type IssueController from '../controllers/issue.ts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

export default class IssueRoute extends Route {
  @service declare api: ApiService
  @service declare session: SessionService

  /** The issue, and its last 10 events, each one with the spans and the logs of its trace. */
  async model({ fingerprint }: { fingerprint: string }) {
    const env = this.session.environment
    const { issue, events, codeHosts } = await this.api.issue(env, fingerprint)
    const details = await Promise.all(
      events.map(async event => {
        if (!event.traceId) return { ...event, spans: [], logs: [] }
        const [spans, logs] = await Promise.all([
          this.api.trace(env, event.traceId),
          this.api.traceLogs(env, event.traceId, event.timestamp),
        ])
        return { ...event, spans, logs }
      }),
    )
    return { issue, events: details, codeHosts: codeHosts ?? {} }
  }

  /** Another issue shows its newest event again. */
  resetController(controller: IssueController) {
    controller.closed = false
  }
}
