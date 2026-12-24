import SelectionController from '../selection.ts'

/** The search text and the selected record of the Logs page (FR-17). */
export default class LogsController extends SelectionController {
  queryParams = ['q', 'sel']
  q = ''
  /** The time between two requests of the live tail, in ms. A test makes it shorter. */
  tailMs = 5000
}
