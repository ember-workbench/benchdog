import {
  consentDecision,
  eventRecord,
  otlpAttributes,
  shouldExpose,
  validateEvent,
} from './observe.js'
import type { ConsentState, EventRecord, EventsFile } from './observe.js'
import { redact } from './redact.js'
import type { ObserveRules } from './redact.js'

/** Who the event is about (OBSERVE.md section 8). `null` leaves the attribute out. */
export interface EventIdentity {
  actor: string | null
  anonymousId: string | null
  session: string | null
}

/** Options for {@link createTracker}. */
export interface TrackerOptions {
  /** Sends one record, for example {@link otlpHttpSender}. */
  send(record: EventRecord): void | Promise<void>
  /** The events file. With it, the tracker checks each event and does not send a bad one. */
  schema?: EventsFile
  /** The Observe rules: the tracker redacts the properties. */
  rules?: ObserveRules
  identity?: () => EventIdentity
  /** The consent state. Without analytics consent, the tracker drops each event. */
  consent?: () => ConsentState
  /** Milliseconds since the epoch. Default `Date.now`. */
  clock?: () => number
}

/** The result of {@link createTracker}. */
export interface Tracker {
  /** Checks, redacts and sends one event. `dropped`: no consent (OBSERVE.md section 3). */
  track(
    name: string,
    properties?: Record<string, unknown>,
  ): Promise<'sent' | 'rejected' | 'dropped'>
  /** The count of rejected events, by `<name> <code> <path>` of the first error. */
  rejects(): Record<string, number>
}

const NO_IDENTITY: EventIdentity = { actor: null, anonymousId: null, session: null }

/**
 * Makes `track()` for an SDK: it checks the event against the schema, redacts the properties,
 * makes the event record (OBSERVE.md section 8) and sends it.
 */
export function createTracker(options: TrackerOptions): Tracker {
  const counts: Record<string, number> = {}
  return {
    async track(name, properties = {}) {
      if (options.consent && consentDecision(options.consent(), 'event') === 'drop')
        return 'dropped'
      if (options.schema) {
        const result = validateEvent(options.schema, name, properties)
        if (!result.valid) {
          const [first] = result.errors
          const key = `${name} ${first!.code} ${first!.path}`
          counts[key] = (counts[key] ?? 0) + 1
          return 'rejected'
        }
      }
      const clean = options.rules ? await redact(properties, options.rules) : properties
      const record = eventRecord({
        name,
        properties: clean,
        time: new Date((options.clock ?? Date.now)()).toISOString(),
        ...(options.identity?.() ?? NO_IDENTITY),
      })
      await options.send(record)
      return 'sent'
    },
    rejects: () => ({ ...counts }),
  }
}

/** Options for {@link otlpHttpSender}. */
export interface OtlpHttpSenderOptions {
  /** The OTLP/HTTP base URL of the Collector, for example `http://localhost:4318`. */
  endpoint: string
  /** The resource attributes: `service.name` and `deployment.environment.name` at least. */
  resource: Record<string, string>
  fetch?: typeof globalThis.fetch
}

/**
 * A sender that posts each record to `<endpoint>/v1/logs` as OTLP/HTTP JSON. shortcut: one
 * request for each event, with no batch and no retry. Upgrade with the RUM core (Phase 24).
 */
export function otlpHttpSender(
  options: OtlpHttpSenderOptions,
): (record: EventRecord) => Promise<void> {
  const url = `${options.endpoint.replace(/\/$/, '')}/v1/logs`
  const resource = { attributes: otlpAttributes(options.resource) }
  return async record => {
    const response = await (options.fetch ?? globalThis.fetch)(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        resourceLogs: [
          { resource, scopeLogs: [{ scope: { name: 'benchdog' }, logRecords: [record] }] },
        ],
      }),
    })
    if (!response.ok) throw new Error(`OTLP export failed: ${response.status}`)
  }
}

/** The event name of an exposure: the OTel semantic convention for a flag evaluation. */
export const EXPOSURE_EVENT = 'feature_flag.evaluation'

/**
 * Logs the exposures of variant flags (OBSERVE.md section 2): one event for each actor, flag
 * and session. The actor is the actor id, else the anonymous id. With neither, no exposure.
 * Give it to `createClient({ onEvaluation })` or `createBenchdog({ onEvaluation })`.
 */
export function createExposureLogger(options: {
  tracker: Tracker
  identity: () => EventIdentity
  /**
   * The most keys that the logger keeps (default 1000). It forgets the oldest key first, and
   * then logs that key again. The ingest removes the copy (OBSERVE.md section 2).
   */
  maxKeys?: number
}): (flag: string, variation: string | null) => void {
  const seen = new Set<string>()
  const max = options.maxKeys ?? 1000
  return (flag, variation) => {
    const id = options.identity()
    const exposure = { actor: id.actor ?? id.anonymousId, flag, session: id.session, variation }
    if (!shouldExpose(seen, exposure)) return
    // A Set keeps the order of insertion, so the first key is the oldest.
    if (seen.size > max) seen.delete(seen.values().next().value!)
    // Nobody waits for the exposure: a failed send must not be an unhandled rejection.
    options.tracker
      .track(EXPOSURE_EVENT, {
        'feature_flag.key': flag,
        'feature_flag.result.variant': variation,
      })
      .catch(() => undefined)
  }
}
