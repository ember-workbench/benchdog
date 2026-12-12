import { tracked } from '@glimmer/tracking'
import type { EventCount, ObserveConfig, RejectCount } from '@benchdog-ts/core'

import { eventRows, type EventRow } from '../components/events-summary.gts'
import SelectionController from '../selection.ts'

/**
 * The Events page. The query parameters keep the text query (`q`), the chip (`chip`), the event
 * in the inspector (`sel`) and the tab of the inspector (`tab`). There is no event page. The chips
 * and the query filter the rows in the browser (the console workspace PRD, FR-12, WI-13).
 */
export default class EventsController extends SelectionController {
  declare model: {
    observe: boolean
    counts: EventCount[]
    rejects: RejectCount[]
    config: ObserveConfig | null
    from: string
  }

  queryParams = ['q', 'chip', 'sel', 'tab']
  @tracked q = ''
  @tracked chip = ''
  @tracked tab = 'properties'

  get all(): EventRow[] {
    return eventRows(this.model.counts, this.model.config?.events ?? null)
  }

  get rejected(): Set<string> {
    return new Set(this.model.rejects.map(r => r.name))
  }

  /** The chips: All, Not in the file and Rejected, each with its count of rows. */
  get chips() {
    const rows = this.all
    return [
      { id: '', label: 'All', count: rows.length },
      {
        id: 'missing',
        label: 'Not in the file',
        count: rows.filter(r => r.schema === 'Not in the file').length,
      },
      {
        id: 'rejected',
        label: 'Rejected',
        count: rows.filter(r => this.rejected.has(r.name)).length,
      },
    ]
  }

  /** Keeps the rows of the chip whose name has the text query. */
  get keep() {
    const q = this.q.trim().toLowerCase()
    const { chip, rejected } = this
    return (r: EventRow) =>
      (chip !== 'missing' || r.schema === 'Not in the file') &&
      (chip !== 'rejected' || rejected.has(r.name)) &&
      (!q || r.name.toLowerCase().includes(q))
  }

  /** The names of the rows that show, for J and K. */
  get ids() {
    return this.all.filter(this.keep).map(r => r.name)
  }

  setQuery = (q: string) => {
    this.q = q
  }

  setChip = (chip: string) => {
    this.chip = chip
  }

  setTab = (tab: string) => {
    this.tab = tab
  }
}
