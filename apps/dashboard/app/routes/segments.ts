import Route from '@ember/routing/route'
import { service } from '@ember/service'

import type SegmentsController from '../controllers/segments.ts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

export default class SegmentsRoute extends Route {
  @service declare api: ApiService
  @service declare session: SessionService

  async model() {
    const env = this.session.environment
    const [{ set }, audience, audit] = await Promise.all([
      this.api.flagSet(env),
      // The audience is optional: without it, an actor list takes each id as it is.
      this.session.audience ? this.api.audience(env).catch(() => null) : null,
      // The History tab. A role with no audit access sees no history.
      // shortcut: the last 500 entries only; an older change of a segment does not show.
      this.api.audit(env, { limit: 500 }).catch(() => ({ entries: [] })),
    ])
    return { set, audience, entries: audit.entries }
  }

  /** The link opens the form one time. A later visit must not open it again. */
  resetController(controller: SegmentsController, isExiting: boolean) {
    if (isExiting) controller.new = null
  }
}
