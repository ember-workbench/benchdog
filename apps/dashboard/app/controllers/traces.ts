import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'

import SelectionController from '../selection.ts'

/** The search text, the range and the selected trace of the traces list (FR-10). */
export default class TracesController extends SelectionController {
  @service declare router: RouterService

  queryParams = ['q', 'range', 'sel']
  @tracked q = ''
  @tracked range = '24h'

  /** Opens the trace page of the selected trace. */
  open = () => {
    if (this.sel) void this.router.transitionTo('trace', this.sel)
  }
}
