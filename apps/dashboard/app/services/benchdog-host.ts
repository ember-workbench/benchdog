import Service from '@ember/service'

import { demoHost } from '../demo-host.ts'
import type { BenchdogHost } from '../host.ts'

const meta = () =>
  document.querySelector<HTMLMetaElement>('meta[name="benchdog-api"]')?.content ?? ''

/** The API path of the `benchdog-api` meta tag, else `api/` next to the page. */
const ownHost = (): BenchdogHost => ({
  api: new URL(meta() || 'api/', document.baseURI.replace(/#.*$/, '')).href.replace(/\/$/, ''),
})

/**
 * The host of the dashboard alone: the page that shows it. `<meta name="benchdog-api"
 * content="demo:memory">` gives the live demo.
 */
export default class BenchdogHostService extends Service implements BenchdogHost {
  #host = meta() === 'demo:memory' ? demoHost() : ownHost()

  readonly api = this.#host.api
  readonly fetch = this.#host.fetch
}
