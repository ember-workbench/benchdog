import { tracked } from '@glimmer/tracking'

import SelectionController from '../selection.ts'

/** The `sel` of the upload form with no release (FR-6 of the console PRD). */
export const NEW = 'new'

/**
 * The Releases page: `sel` is the release in the inspector, or `new` for the upload form, and
 * `tab` the tab of a release (`files` or `upload`, console WI-11).
 */
export default class ReleasesController extends SelectionController {
  queryParams = ['sel', 'tab']
  @tracked tab = 'files'

  setTab = (tab: string) => {
    this.tab = tab
  }
}
