// What the dashboard takes from the app that shows it. The dashboard alone gives its own
// (services/benchdog-host.ts). A host app that mounts `@benchdog-ts/dashboard-engine` gives a
// service `benchdog-host` of this shape. `packages/dashboard-engine` publishes this file as its
// types: keep it free of imports.

export interface BenchdogHost {
  /** The URL of the admin API, or its path in the host. No end slash. */
  readonly api: string
  /**
   * Sends each request to the admin API. With none, the dashboard uses the `fetch` of the browser.
   * A host can give its own, for example to open its sign-in page after a 401.
   */
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>
}
