import { service } from '@ember/service'
import { tracked } from '@glimmer/tracking'
import type RouterService from '@ember/routing/router-service'
import type { Experiment } from '@benchdog-ts/core'

import SelectionController from '../selection.ts'
import type { ExperimentResults } from '../services/api.ts'

/** The status chips of the Experiments page (the console workspace PRD, FR-12, WI-13). */
const STATUSES = [
  { id: 'running', label: 'Running' },
  { id: 'draft', label: 'Draft' },
  { id: 'stopped', label: 'Stopped' },
] as const

/**
 * The Experiments page. The query parameters keep the text query (`q`), the status chip
 * (`chip`), the selected experiment (`sel`) and the tab of the inspector (`tab`). The page
 * filters the experiments of the route in the browser.
 */
export default class ExperimentsController extends SelectionController {
  @service declare router: RouterService
  declare model: { experiments: Experiment[] | null; results: Record<string, ExperimentResults> }

  queryParams = ['q', 'chip', 'sel', 'tab']
  @tracked q = ''
  @tracked chip = ''
  @tracked tab = 'results'

  /** The chips, each with the count of the experiments in its status. */
  get chips() {
    const all = this.model.experiments ?? []
    return STATUSES.map(s => ({ ...s, count: all.filter(e => e.status === s.id).length }))
  }

  /** The experiments in the chip, with the text query in the key, the flag or the metric. */
  get experiments() {
    const q = this.q.trim().toLowerCase()
    return (this.model.experiments ?? []).filter(
      e =>
        (!this.chip || e.status === this.chip) &&
        (!q || `${e.key} ${e.flag} ${e.primary.id}`.toLowerCase().includes(q)),
    )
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

  /** Opens the experiment page of the selected experiment. */
  open = () => {
    if (this.sel) void this.router.transitionTo('experiment', this.sel)
  }
}
