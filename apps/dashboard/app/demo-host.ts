import type { BenchdogHost } from './host.ts'

const API = 'http://benchdog.demo/api'

/**
 * The host of the live demo: the real admin API on a store in memory in this page, with seeded
 * flags. The first request loads and starts the demo. Each later one has the same store.
 */
export function demoHost(): Required<BenchdogHost> {
  let demo: Promise<Required<BenchdogHost>['fetch']> | undefined
  return {
    api: API,
    async fetch(url, init) {
      demo ??= import('./demo.ts').then(m => m.demoFetch(API))
      return (await demo)(url, init)
    },
  }
}
