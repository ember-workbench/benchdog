import SelectionController from '../selection.ts'

/** The data requests: `sel` holds the form in the inspector, `export` or `delete`. */
export default class SubjectsController extends SelectionController {
  newExport = () => this.select('export')
  newDeletion = () => this.select('delete')
}
