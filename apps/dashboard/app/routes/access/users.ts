import Route from '@ember/routing/route'
import { service } from '@ember/service'

import type ApiService from '../../services/api.ts'

/** The users, the grants (for the roles and the tenants of each user) and the role names. */
export default class AccessUsersRoute extends Route {
  @service declare api: ApiService

  async model() {
    const [users, grants, roles] = await Promise.all([
      this.api.authzUsers(),
      this.api.authzGrants(),
      this.api.authzRoles(),
    ])
    return { users, grants, roles: Object.keys(roles.roles).sort() }
  }
}
