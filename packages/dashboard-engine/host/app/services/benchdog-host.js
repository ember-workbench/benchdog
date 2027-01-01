import Service, { service } from '@ember/service'
import { demoHost } from 'benchdog-dashboard/demo-host.ts'

/** With `?demo`, the host gives the live demo: it has data for each page, also for Observe. */
const demo = new URLSearchParams(location.search).has('demo') ? demoHost() : undefined

/** The host of the dashboard (`BenchdogHost` of `@benchdog-ts/dashboard-engine/host`). */
export default class BenchdogHostService extends Service {
  @service router

  api = demo?.api ?? '/api/benchdog'

  /** A person with no session goes to the sign-in page of the host. */
  async fetch(url, init) {
    const answer = await (demo ?? globalThis).fetch(url, init)
    if (answer.status === 401) this.router.transitionTo('sign-in')
    return answer
  }
}
