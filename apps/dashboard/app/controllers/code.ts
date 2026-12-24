import { tracked } from '@glimmer/tracking'

import SelectionController from '../selection.ts'

/**
 * The query parameters of the Code page (FR-18): the file, the selected line and the days. With no
 * file, `sel` is the selected file (`<service>/<file>`). With a file, `line` is the selected line.
 */
export default class CodeController extends SelectionController {
  queryParams = ['file', 'line', 'days', 'sel']
  @tracked file = ''
  @tracked line = ''
  @tracked days = '7'
}
