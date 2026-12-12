import { tracked } from '@glimmer/tracking'

import SelectionController from '../selection.ts'

/**
 * `sel` is the segment in the inspector. `?new=list` (the Audience page links to it) or
 * `?new=segment` opens the form for a new actor list or segment there. `q` filters the list,
 * and `tab` is the tab of the inspector.
 */
export default class SegmentsController extends SelectionController {
  queryParams = ['new', 'sel', 'q', 'tab']
  @tracked new: string | null = null
  @tracked q = ''
  @tracked tab = 'edit'

  setQuery = (q: string) => {
    this.q = q
  }

  setTab = (tab: string) => {
    this.tab = tab
  }

  close = () => {
    this.sel = ''
    this.new = null
  }
}
