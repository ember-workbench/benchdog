import Route from '@ember/routing/route'
import { service } from '@ember/service'

import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

export default class ReleasesRoute extends Route {
  @service declare api: ApiService
  @service declare session: SessionService

  /**
   * `releases` is `null` when the backend keeps no source maps, and `code` is `null` when it keeps
   * no Observe config. `issues` gives the new issues of each release.
   */
  async model() {
    const env = this.session.environment
    const [releases, code, issues] = await Promise.all([
      this.api.sourceMapReleases(env),
      this.api.releaseCodes(env),
      // The Issues column (console WI-11). A backend with no Observe store has no issues.
      this.api.issues(env).catch(() => []),
    ])
    return { releases, code, issues }
  }
}
