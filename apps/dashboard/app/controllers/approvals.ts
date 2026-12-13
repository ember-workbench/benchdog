import { tracked } from '@glimmer/tracking'

import SelectionController from '../selection.ts'

/**
 * `sel` is the id of the approval in the inspector, `chip` the filter of the list (`mine` or
 * `''`), and `tab` the tab of the inspector.
 */
export default class ApprovalsController extends SelectionController {
  queryParams = ['sel', 'chip', 'tab']
  @tracked chip = ''
  @tracked tab = 'diff'

  setChip = (chip: string) => {
    this.chip = chip
  }

  setTab = (tab: string) => {
    this.tab = tab
  }
}
