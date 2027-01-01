import Route from '@ember/routing/route'
import { service } from '@ember/service'

import type SessionService from '../services/session.ts'

export default class ApplicationRoute extends Route {
  @service declare session: SessionService

  async model() {
    await this.session.load()
  }
}
