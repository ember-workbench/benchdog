import Controller from '@ember/controller'
import { tracked } from '@glimmer/tracking'

/** The flag page: `tab` is the tab of the A-R1-Flag board that shows. */
export default class FlagController extends Controller {
  queryParams = ['tab']
  @tracked tab = 'targeting'

  setTab = (tab: string) => {
    this.tab = tab
  }
}
