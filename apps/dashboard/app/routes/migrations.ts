import Route from '@ember/routing/route'
import { service } from '@ember/service'

import type ApiService from '../services/api.ts'

export default class MigrationsRoute extends Route {
  @service declare api: ApiService

  /** `installed` is `false` when the host has no Migrate runtime. */
  async model() {
    const migrations = await this.api.migrations()
    return { migrations: migrations ?? [], installed: migrations !== null }
  }
}
