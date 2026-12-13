import Route from '@ember/routing/route'
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'

/** `/access` opens the Users section, as the board does (A-T5). */
export default class AccessIndexRoute extends Route {
  @service declare router: RouterService

  beforeModel() {
    this.router.replaceWith('access.users')
  }
}
