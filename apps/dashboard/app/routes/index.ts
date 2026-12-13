import Route from '@ember/routing/route'
import { service } from '@ember/service'

import { hourWindow } from '../components/hour-bars.gts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

export default class IndexRoute extends Route {
  @service declare api: ApiService
  @service declare session: SessionService

  async model() {
    const env = this.session.environment
    const day = hourWindow(24)
    const [{ set }, usage, audit, approvals, issues, exposures] = await Promise.all([
      this.api.flagSet(env),
      this.api.usage(env),
      // The Changed column and the History tab. A role with no audit access sees no times.
      // shortcut: the last 500 entries only; a flag with no change in them has no Changed time.
      // `null` when the request fails: the page then says "Not known".
      this.api.audit(env, { limit: 500 }).catch(() => null),
      // The pending changes for the inspector. They are optional: a failure must not hide the flags.
      this.api.approvals(env).catch(() => []),
      // "Related in Observe" in the inspector (FR-7): the issues first seen after the last change.
      // `null` when the request fails: the inspector then says "Not known".
      this.session.observe ? this.api.issues(env).catch(() => null) : [],
      // Exposures 24 h (WI-1 of the console API data PRD). `null` with no Observe store, or when
      // the request fails: the page then has no column (NFR-1).
      this.session.observe ? this.api.exposures(env, day.from, day.to).catch(() => null) : null,
    ])
    return {
      flags: Object.values(set.flags).sort((a, b) => a.key.localeCompare(b.key)),
      usage,
      // The rules in the inspector name segments.
      segments: Object.keys(set.segments ?? {}).sort(),
      entries: audit?.entries ?? [],
      auditRead: audit !== null,
      approvals,
      issues,
      exposures,
      exposureStart: day.start,
    }
  }
}
