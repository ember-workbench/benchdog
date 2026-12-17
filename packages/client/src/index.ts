import type { BooleanKey, ClientPayload, FlagDeclarations, Json, ValueOf } from '@benchdog-ts/core'

export { createConsent } from './consent.js'
export type { Consent, ConsentOptions, ConsentStorage } from './consent.js'
export type { ConsentDecision, ConsentState, EventIdentity } from '@benchdog-ts/core'

export type {
  BooleanKey,
  ClientPayload,
  FlagDeclaration,
  FlagDeclarations,
  Json,
  ValueOf,
} from '@benchdog-ts/core'

/** Declares the flags that an app uses (the same as `defineFlags` in `@benchdog-ts/core`). */
export function defineFlags<const D extends FlagDeclarations>(declarations: D): D {
  return declarations
}

interface EventSourceLike {
  addEventListener(type: string, listener: () => void): void
  close(): void
}

/** Options for {@link createClient}. */
export interface ClientOptions<D extends FlagDeclarations> {
  /** The flag declarations from `defineFlags`, for types. */
  flags?: D
  /** Where the Benchdog API is mounted. Default `/benchdog/api`. */
  baseUrl?: string
  /** The environment. Default: the server's first environment. */
  environment?: string
  /** A payload from the server, for example from {@link readPayload}. Without it, `ready()` fetches one. */
  payload?: ClientPayload
  /** Listen on `GET /stream`, and fetch the payload again after each change. */
  live?: boolean
  /** Keep overrides in `localStorage`, so they stay after a reload. For the dev toolbar. */
  persistOverrides?: boolean
  fetch?: (url: string, init: RequestInit) => Promise<Response>
  EventSource?: new (url: string) => EventSourceLike
  /**
   * Called when the app reads a flag that the payload has (not an override), with its
   * variation. Give it `createExposureLogger` to log exposures (OBSERVE.md section 2).
   */
  onEvaluation?: (key: string, variation: string | null) => void
}

/** The browser client. */
export interface BrowserClient<D extends FlagDeclarations> {
  ready(): Promise<void>
  refresh(): Promise<void>
  settled(): Promise<void>
  enabled(key: BooleanKey<D>): boolean
  value<K extends keyof D & string>(key: K, defaultValue: ValueOf<D[K]>): ValueOf<D[K]>
  /** The variation key from the server, or `undefined`. Overrides do not change it. */
  variation(key: keyof D & string): string | null | undefined
  readonly payload: ClientPayload | undefined
  /** Calls `listener` after each change of values. Returns a function that removes it. */
  subscribe(listener: () => void): () => void
  /** Sets a local value that wins over the server. For development and tests. */
  override<K extends keyof D & string>(key: K, value: ValueOf<D[K]>): void
  overrides(): Record<string, Json>
  clearOverrides(): void
  close(): void
}

const STORAGE_KEY = 'benchdog:overrides'

const storage = {
  read(): Record<string, Json> {
    try {
      const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
      return raw ? (JSON.parse(raw) as Record<string, Json>) : {}
    } catch {
      return {}
    }
  },
  write(values: Record<string, Json>) {
    try {
      if (Object.keys(values).length === 0) globalThis.localStorage?.removeItem(STORAGE_KEY)
      else globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(values))
    } catch {
      // Storage is blocked (a private window). Overrides then last for this page only.
    }
  },
}

/** Reads a payload that the server put in the page: `<script type="application/json" id="benchdog-payload">`. */
export function readPayload(id = 'benchdog-payload'): ClientPayload | undefined {
  const text = globalThis.document?.getElementById(id)?.textContent
  if (!text) return undefined
  try {
    return JSON.parse(text) as ClientPayload
  } catch {
    return undefined
  }
}

/** The base URL and the environment query of the API. */
const resolveEndpoint = (options: ClientOptions<FlagDeclarations>) => ({
  baseUrl: (options.baseUrl ?? '/benchdog/api').replace(/\/$/, ''),
  query: options.environment ? `?env=${encodeURIComponent(options.environment)}` : '',
})

/** The change stream, when the options ask for it and the page has an `EventSource`. */
const openSource = (
  options: ClientOptions<FlagDeclarations>,
  url: string,
): EventSourceLike | undefined => {
  const Source =
    options.EventSource ??
    (globalThis as { EventSource?: ClientOptions<FlagDeclarations>['EventSource'] }).EventSource
  return options.live && Source ? new Source(url) : undefined
}

/**
 * Creates the browser client. The server evaluates the flags; the client only reads the
 * results, so rules and other users stay on the server.
 */
export function createClient<D extends FlagDeclarations = FlagDeclarations>(
  options: ClientOptions<D> = {},
): BrowserClient<D> {
  const { baseUrl, query } = resolveEndpoint(options)
  const doFetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init))
  const listeners = new Set<() => void>()
  let payload = options.payload
  let local: Record<string, Json> = options.persistOverrides ? storage.read() : {}
  let pending: Promise<void> = Promise.resolve()

  const notify = () => {
    for (const listener of listeners) listener()
  }

  const load = async () => {
    const response = await doFetch(`${baseUrl}/client${query}`, { credentials: 'same-origin' })
    if (!response.ok) throw new Error(`Benchdog: GET /client failed with ${response.status}`)
    payload = (await response.json()) as ClientPayload
    notify()
  }
  const refresh = () => {
    const next = pending.then(load, load)
    pending = next.catch(() => undefined)
    return next
  }
  const first = payload ? Promise.resolve() : refresh()

  const source = openSource(options, `${baseUrl}/stream${query}`)
  source?.addEventListener('change', () => void refresh().catch(() => undefined))

  const read = (key: string): Json | undefined => {
    if (key in local) return local[key]
    const flag = payload?.flags[key]
    if (flag) options.onEvaluation?.(key, flag.variation)
    return flag?.value
  }

  const setLocal = (next: Record<string, Json>) => {
    local = next
    if (options.persistOverrides) storage.write(local)
    notify()
  }

  return {
    ready: () => first,
    refresh,
    settled: () => pending,
    enabled: key => read(key) === true,
    value: (key, defaultValue) => {
      const v = read(key)
      return (v === undefined || v === null ? defaultValue : v) as typeof defaultValue
    },
    variation: key => payload?.flags[key]?.variation,
    get payload() {
      return payload
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    override: (key, value) => setLocal({ ...local, [key]: value as Json }),
    overrides: () => ({ ...local }),
    clearOverrides: () => setLocal({}),
    close: () => source?.close(),
  }
}
