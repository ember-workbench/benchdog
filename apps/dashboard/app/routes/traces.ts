import Route from '@ember/routing/route'
import { service } from '@ember/service'

import { hourWindow } from '../components/hour-bars.gts'
import { parseTraceSearch } from '../observe.ts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

interface Params {
  q?: string
  range?: string
}

/** The hours of each range button. */
export const RANGE_HOURS: Record<string, number> = { '1h': 1, '24h': 24, '7d': 24 * 7 }

export default class TracesRoute extends Route {
  @service declare api: ApiService
  @service declare session: SessionService

  queryParams = {
    q: { refreshModel: true },
    range: { refreshModel: true },
  }

  /**
   * The traces of the range that match the search, the facets of the same search, and the AI
   * models of the last 7 days. A search with an error gives the traces with no filter; the form
   * shows the error.
   *
   * The 24 h and 7 d ranges are whole hours to the end of this hour, so the chart by hour (FR-4 of
   * the console API data PRD) has one bar for each hour of the range. The 1 h range has no chart.
   */
  async model(params: Params) {
    const env = this.session.environment
    const hours = RANGE_HOURS[params.range ?? ''] ?? 24
    const { query, errors } = parseTraceSearch(params.q ?? '')
    const window = hours >= 24 ? hourWindow(hours) : null
    const [{ traces, facets }, models] = await Promise.all([
      this.api.searchTraces(env, errors.length ? {} : query, hours, window ?? undefined),
      this.api.aiUsage(env),
    ])
    const chart = window ? { start: window.start, hours } : null
    return { traces, facets, models, q: params.q ?? '', chart }
  }
}
