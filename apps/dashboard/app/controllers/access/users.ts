import { tracked } from '@glimmer/tracking'

import SelectionController from '../../selection.ts'

/**
 * The users of Access: `sel` holds the id of the user in the inspector, `q` the text query and
 * `tab` the tab of the inspector (`effective` or `explain`).
 */
export default class AccessUsersController extends SelectionController {
  queryParams = ['sel', 'q', 'tab']
  @tracked q = ''
  @tracked tab = 'effective'

  setQuery = (q: string) => {
    this.q = q
  }

  setTab = (tab: string) => {
    this.tab = tab
  }
}
