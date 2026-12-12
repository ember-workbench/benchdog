import Controller from '@ember/controller'
import { tracked } from '@glimmer/tracking'

/**
 * The controller of a list page with an inspector (the console workspace PRD, FR-2): the `sel`
 * query parameter holds the id of the row that the inspector shows. A subclass adds `sel` to its
 * own `queryParams`.
 */
export default class SelectionController extends Controller {
  queryParams: readonly string[] = ['sel']
  @tracked sel = ''

  select = (id: string) => {
    this.sel = id
  }

  close = () => {
    this.sel = ''
  }
}
