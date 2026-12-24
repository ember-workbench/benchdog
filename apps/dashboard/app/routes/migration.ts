import Route from '@ember/routing/route'
import { service } from '@ember/service'

import type ApiService from '../services/api.ts'

export default class MigrationRoute extends Route {
  @service declare api: ApiService

  model({ id }: { id: string }) {
    return this.api.migration(id)
  }
}
