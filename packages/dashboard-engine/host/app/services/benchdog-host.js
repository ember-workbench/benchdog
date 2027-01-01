import Service from '@ember/service'
import { demoHost } from 'benchdog-dashboard/demo-host.ts'

/** With `?demo`, the host gives the live demo: it has data for each page, also for Observe. */
const demo = new URLSearchParams(location.search).has('demo') ? demoHost() : undefined

/** The host of the dashboard (`BenchdogHost` of `@benchdog-ts/dashboard-engine/host`). */
export default class BenchdogHostService extends Service {
  api = demo?.api ?? '/api/benchdog'
  fetch = demo?.fetch
}
