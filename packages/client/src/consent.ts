import { consentDecision, consentMode, initialConsent } from '@benchdog-ts/core'
import type { ConsentDecision, ConsentMode, ConsentState, EventIdentity } from '@benchdog-ts/core'

type Choice = NonNullable<ConsentState['choice']>

/** The part of `Storage` that the consent service uses. */
export interface ConsentStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/** Options for {@link createConsent}. */
export interface ConsentOptions {
  /** `opt-in` (GDPR) or `opt-out` (CCPA). Use `rules.consent.mode` of the payload. Default `opt-in`. */
  mode?: ConsentMode
  /** The version of the consent settings. A new version asks the user again. Default `1`. */
  version?: string
  /** Where the Benchdog API is mounted. Default `/benchdog/api`. */
  baseUrl?: string
  environment?: string
  /** Where the choice and the anonymous id are kept. Default `localStorage`. */
  storage?: ConsentStorage | null
  /** Where the session id is kept. Default `sessionStorage`. */
  session?: ConsentStorage | null
  /** Global Privacy Control. Default `navigator.globalPrivacyControl`. */
  gpc?: boolean
  fetch?: (url: string, init: RequestInit) => Promise<Response>
  /** Google Consent Mode v2. Default `window.gtag`, when the page has it. */
  gtag?: ((...args: unknown[]) => void) | null
  /** Makes a new id. Default `crypto.randomUUID`. */
  random?: () => string
}

/** The headless consent service (OBSERVE.md section 3). A banner or a dialog calls `choose`. */
export interface Consent {
  state(): ConsentState
  /** Did the user make a choice for this version? A banner shows until then. */
  hasChoice(): boolean
  /** What consent lets through for one kind of record. */
  decision(kind: string): ConsentDecision
  /** Keeps the choice, sends it to the consent log, and updates Google Consent Mode. */
  choose(choice: Choice): Promise<void>
  /**
   * The ids for event records. Before analytics consent, all are `null` (the cookieless mode),
   * and no id is kept.
   */
  identity(): EventIdentity
  /** Links the anonymous id to the signed-in actor (`POST /observe/identify`). */
  identify(): Promise<void>
  /** Calls `listener` after each choice. Returns a function that removes it. */
  subscribe(listener: () => void): () => void
}

const CONSENT_KEY = 'benchdog:consent'
const ANONYMOUS_KEY = 'benchdog:anonymous_id'
const SESSION_KEY = 'benchdog:session_id'

const safe = <T>(read: () => T): T | null => {
  try {
    return read()
  } catch {
    return null
  }
}

type Gtag = (...args: unknown[]) => void
type Send = (url: string, init: RequestInit) => Promise<Response>

/** The browser places that the consent service uses, with the defaults of the page. */
interface Places {
  storage: ConsentStorage | null
  session: ConsentStorage | null
  gpc: boolean
  gtag: Gtag | null
  send: Send
  random: () => string
}

const resolveGpc = (options: ConsentOptions): boolean =>
  options.gpc ??
  (globalThis.navigator as { globalPrivacyControl?: boolean } | undefined)?.globalPrivacyControl ===
    true

const resolveGtag = (options: ConsentOptions): Gtag | null =>
  options.gtag === undefined ? ((globalThis as { gtag?: Gtag }).gtag ?? null) : options.gtag

const resolvePlaces = (options: ConsentOptions): Places => ({
  storage: options.storage === undefined ? safe(() => globalThis.localStorage) : options.storage,
  session: options.session === undefined ? safe(() => globalThis.sessionStorage) : options.session,
  gpc: resolveGpc(options),
  gtag: resolveGtag(options),
  send: options.fetch ?? ((url, init) => globalThis.fetch(url, init)),
  random: options.random ?? (() => globalThis.crypto.randomUUID()),
})

/** The choice that the storage holds for this version, or `null`. */
const readChoice = (storage: ConsentStorage | null, version: string): Choice | null => {
  const stored = safe(() => JSON.parse(storage?.getItem(CONSENT_KEY) ?? 'null')) as {
    choice: Choice
    version: string
  } | null
  return stored?.version === version ? stored.choice : null
}

/** Makes the consent service. */
export function createConsent(options: ConsentOptions = {}): Consent {
  const mode = options.mode ?? 'opt-in'
  const version = options.version ?? '1'
  const base = (options.baseUrl ?? '/benchdog/api').replace(/\/$/, '')
  const { storage, session, gpc, gtag, send, random } = resolvePlaces(options)
  const listeners = new Set<() => void>()

  let chosen = readChoice(storage, version)
  let state: ConsentState = chosen ? { choice: chosen, gpc } : initialConsent(mode, gpc)

  const analytics = () => consentDecision(state, 'event') === 'full'

  /** The id of a key, made when it is missing. With no analytics consent, no id is kept. */
  const id = (place: ConsentStorage | null, key: string): string | null => {
    if (!analytics()) return null
    const found = safe(() => place?.getItem(key) ?? null)
    if (found) return found
    const made = random()
    safe(() => place?.setItem(key, made))
    return made
  }

  const forget = () => {
    safe(() => storage?.removeItem(ANONYMOUS_KEY))
    safe(() => session?.removeItem(SESSION_KEY))
  }
  if (!analytics()) forget()
  gtag?.('consent', 'default', consentMode(state))

  const environment = options.environment ? { environment: options.environment } : {}
  const post = (path: string, body: object) =>
    send(`${base}${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then(
      () => undefined,
      () => undefined,
    )

  return {
    state: () => ({ choice: state.choice ? { ...state.choice } : null, gpc: state.gpc }),
    hasChoice: () => chosen !== null,
    decision: kind => consentDecision(state, kind),
    async choose(choice) {
      chosen = { ...choice }
      state = { choice: chosen, gpc }
      safe(() => storage?.setItem(CONSENT_KEY, JSON.stringify({ choice: chosen, version })))
      if (!analytics()) forget()
      gtag?.('consent', 'update', consentMode(state))
      for (const listener of listeners) listener()
      const anonymousId = id(storage, ANONYMOUS_KEY)
      await post('/observe/consent', {
        ...environment,
        ...(anonymousId ? { anonymousId } : {}),
        choice: chosen,
        gpc,
        version,
      })
    },
    identity: () => ({
      actor: null,
      anonymousId: id(storage, ANONYMOUS_KEY),
      session: id(session, SESSION_KEY),
    }),
    async identify() {
      const anonymousId = id(storage, ANONYMOUS_KEY)
      if (consentDecision(state, 'identify') !== 'full' || !anonymousId) return
      await post('/observe/identify', { ...environment, anonymousId })
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
