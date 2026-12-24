import { tracked } from '@glimmer/tracking'

import SelectionController from '../selection.ts'

/**
 * `sel` is `group:<key>` or `list:<name>`: a group and an actor list can have the same name.
 * `view` is the table that shows: `groups`, `lists` or `types` (A-R4-Audience board).
 */
export default class AudienceController extends SelectionController {
  queryParams = ['sel', 'view']
  @tracked view = ''

  setView = (view: string) => {
    this.view = view
  }
}
