import Route from '@ember/routing/route'
import { service } from '@ember/service'

import { subjectOf } from '../approval-diff.ts'
import { hourWindow } from '../components/hour-bars.gts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

export default class FlagRoute extends Route {
  @service declare api: ApiService
  @service declare session: SessionService

  async model({ key }: { key: string }) {
    const env = this.session.environment
    const day = hourWindow(24)
    const [{ flag, etag }, { set }, audit, references, audience, approvals, exposures] =
      await Promise.all([
        this.api.flag(env, key),
        this.api.flagSet(env),
        this.api.audit(env, { flag: key, limit: 20 }),
        // The references are optional. A failure must not hide the flag and its kill switch.
        this.api.references().catch(() => 'failed' as const),
        // The audience is optional also: without it, the form takes ids and group names as text.
        this.session.audience ? this.api.audience(env).catch(() => null) : null,
        // The pending pill. It is optional: a failure must not hide the flag.
        this.api.approvals(env).catch(() => []),
        // The Usage tab (FR-2 of the console API data PRD). With no Observe store, or when the
        // request fails, the page has no Usage tab (NFR-1).
        this.session.observe
          ? this.api.exposures(env, day.from, day.to, key).catch(() => null)
          : null,
      ])
    return {
      flag,
      etag,
      segments: Object.keys(set.segments ?? {}).sort(),
      entries: audit.entries,
      references,
      audience,
      pending: approvals.filter(a => a.change.kind.endsWith('Flag') && subjectOf(a.change) === key)
        .length,
      exposures,
      exposureStart: day.start,
    }
  }
}
