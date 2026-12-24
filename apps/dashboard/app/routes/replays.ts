import Route from '@ember/routing/route'
import { service } from '@ember/service'

import type ApiService from '../services/api.ts'
import type { ReplayListData } from '../services/api.ts'
import type SessionService from '../services/session.ts'

export default class ReplaysRoute extends Route {
  @service declare api: ApiService
  @service declare session: SessionService

  queryParams = {
    q: { refreshModel: true },
    signal: { refreshModel: true },
    days: { refreshModel: true },
    min: { refreshModel: true },
  }

  /** The replays of the range, with the filters of the URL. The API filters them (NFR-5). */
  async model(params: {
    q?: string
    signal?: string
    days?: string
    min?: string
  }): Promise<ReplayListData> {
    return this.api.replayList(this.session.environment, {
      q: params.q ?? '',
      signal: params.signal ?? '',
      days: params.days === '1h' ? 1 / 24 : Number(params.days || 7),
      minDurationMs: params.min ? Number(params.min) : undefined,
    })
  }
}
