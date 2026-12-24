import { tracked } from '@glimmer/tracking'

import SelectionController from '../selection.ts'

/**
 * The query parameters of the Replays page (FR-14): `q` (text in the person, the URL or the
 * replay id), `signal` (`error`, `failed`, `rage` or `dead`), `days` (`1h`, 1, 7 or 30), `min` (the
 * minimum duration in ms) and `sel` (the session or page load in the inspector, console WI-4).
 */
export default class ReplaysController extends SelectionController {
  queryParams = ['q', 'signal', 'days', 'min', 'sel']
  @tracked q = ''
  @tracked signal = ''
  @tracked days = '7'
  @tracked min = ''
}
