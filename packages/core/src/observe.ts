import { canonicalJson } from './audit.js'
import { asciiLower, byCodeUnit, encoder } from './text.js'

/**
 * The version of `spec/OBSERVE_VERSION` that this package follows. The Ruby and Python cores
 * have the same constant, and each test suite checks it against that file.
 */
export const OBSERVE_VERSION = '0.7'

// ---- Typed events (OBSERVE.md section 1) ----

/** A type name of the event schema subset. */
export type EventType = 'string' | 'number' | 'integer' | 'boolean' | 'null' | 'array' | 'object'

/** A schema of the event schema subset (OBSERVE.md section 1.1). */
export interface EventSchema {
  description?: string
  type?: EventType | EventType[]
  enum?: (string | number | boolean | null)[]
  properties?: Record<string, EventSchema>
  required?: string[]
  additionalProperties?: boolean
  items?: EventSchema
}

/** The `benchdog.events.json` file. */
export interface EventsFile {
  events: Record<string, EventSchema>
}

/** The code of an event validation error. */
export type EventErrorCode = 'UNKNOWN_EVENT' | 'TYPE' | 'ENUM' | 'REQUIRED' | 'ADDITIONAL'

/** The result of {@link validateEvent}. */
export type EventValidation =
  { valid: true } | { valid: false; errors: { path: string; code: EventErrorCode }[] }

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const hasType = (value: unknown, type: EventType): boolean => {
  switch (type) {
    case 'null':
      return value === null
    case 'array':
      return Array.isArray(value)
    case 'object':
      return isObject(value)
    case 'integer':
      return Number.isInteger(value)
    default:
      return typeof value === type
  }
}

const pointer = (path: string, name: string | number): string =>
  `${path}/${String(name).replace(/~/g, '~0').replace(/\//g, '~1')}`

/** Checks one event against the events file (OBSERVE.md section 1.2). */
export function validateEvent(
  file: EventsFile,
  name: string,
  properties: unknown,
): EventValidation {
  const schema = Object.hasOwn(file.events, name) ? file.events[name] : undefined
  if (!schema) return { valid: false, errors: [{ path: '', code: 'UNKNOWN_EVENT' }] }
  const errors: { path: string; code: EventErrorCode }[] = []

  const checkKeys = (s: EventSchema, value: Record<string, unknown>, path: string): void => {
    for (const key of s.required ?? []) {
      if (!Object.hasOwn(value, key)) errors.push({ path: pointer(path, key), code: 'REQUIRED' })
    }
    for (const [key, v] of Object.entries(value)) {
      const sub = s.properties && Object.hasOwn(s.properties, key) ? s.properties[key] : undefined
      if (sub) check(sub, v, pointer(path, key))
      else if (s.additionalProperties === false) {
        errors.push({ path: pointer(path, key), code: 'ADDITIONAL' })
      }
    }
  }
  const check = (s: EventSchema, value: unknown, path: string): void => {
    const { items } = s
    if (s.type !== undefined && ![s.type].flat().some(t => hasType(value, t))) {
      errors.push({ path, code: 'TYPE' })
    } else if (s.enum && !s.enum.some(item => typeof item === typeof value && item === value)) {
      errors.push({ path, code: 'ENUM' })
    } else if (isObject(value)) checkKeys(s, value, path)
    else if (items && Array.isArray(value)) {
      value.forEach((v, i) => check(items, v, pointer(path, i)))
    }
  }

  // An event schema is an object schema.
  check({ type: 'object', ...schema }, properties, '')
  if (errors.length === 0) return { valid: true }
  errors.sort((a, b) => byCodeUnit(a.path, b.path) || byCodeUnit(a.code, b.code))
  return { valid: false, errors }
}

// ---- Exposure dedupe (OBSERVE.md section 2) ----

/** One flag evaluation, for the exposure dedupe. */
export interface Exposure {
  actor: string | null
  flag: string
  session: string | null
  variation: string | null
}

/**
 * Is this the first exposure for its actor, flag and session? It adds the key to `seen`.
 * `seen` has no size limit here. `createExposureLogger` keeps at most `maxKeys` keys.
 */
export function shouldExpose(seen: Set<string>, evaluation: Exposure): boolean {
  const { actor, flag, session, variation } = evaluation
  if (actor === null || variation === null) return false
  const key = canonicalJson([actor, flag, session])
  if (seen.has(key)) return false
  seen.add(key)
  return true
}

// ---- Consent (OBSERVE.md section 3) ----

/** The consent choice of a user, and Global Privacy Control. */
export interface ConsentState {
  choice: { analytics?: boolean; replay?: boolean; marketing?: boolean } | null
  gpc: boolean
}

/** What the SDK does with one record. */
export type ConsentDecision = 'full' | 'anonymous' | 'drop'

const ANONYMOUS_KINDS = ['page_view', 'web_vital', 'error']
const ANALYTICS_KINDS = ['event', 'exposure', 'identify', 'span', 'log']

/** What consent lets through for one kind of record (OBSERVE.md section 3.1). */
export function consentDecision(state: ConsentState, kind: string): ConsentDecision {
  const analytics = state.choice?.analytics === true
  if (kind === 'consent') return 'full'
  if (ANONYMOUS_KINDS.includes(kind)) return analytics ? 'full' : 'anonymous'
  if (ANALYTICS_KINDS.includes(kind)) return analytics ? 'full' : 'drop'
  if (kind === 'replay') return analytics && state.choice?.replay === true ? 'full' : 'drop'
  if (kind === 'marketing') return state.choice?.marketing === true && !state.gpc ? 'full' : 'drop'
  return 'drop'
}

/** The consent mode of the rules (OBSERVE.md section 3.3). */
export type ConsentMode = 'opt-in' | 'opt-out'

/** The state before the user makes a choice (OBSERVE.md section 3.3). */
export function initialConsent(mode: ConsentMode, gpc: boolean): ConsentState {
  if (mode === 'opt-in') return { choice: null, gpc }
  return { choice: { analytics: true, replay: false, marketing: !gpc }, gpc }
}

/** The four keys of Google Consent Mode v2. */
export interface ConsentModeKeys {
  ad_personalization: 'granted' | 'denied'
  ad_storage: 'granted' | 'denied'
  ad_user_data: 'granted' | 'denied'
  analytics_storage: 'granted' | 'denied'
}

/** A consent state as Google Consent Mode v2 keys (OBSERVE.md section 3.4). */
export function consentMode(state: ConsentState): ConsentModeKeys {
  const ads = consentDecision(state, 'marketing') === 'full' ? 'granted' : 'denied'
  return {
    ad_personalization: ads,
    ad_storage: ads,
    ad_user_data: ads,
    analytics_storage: state.choice?.analytics === true ? 'granted' : 'denied',
  }
}

// ---- Replay masks (OBSERVE.md section 5) ----

/** An element in a replay path. */
export interface ReplayElement {
  tag: string
  attrs: Record<string, string>
}

const SELECTOR =
  /^([A-Za-z][A-Za-z0-9-]*)?((?:#[A-Za-z0-9_-]+|\.[A-Za-z0-9_-]+|\[[A-Za-z0-9_:.-]+(?:="[^"]*")?\])*)$/
const PART = /#([A-Za-z0-9_-]+)|\.([A-Za-z0-9_-]+)|\[([A-Za-z0-9_:.-]+)(?:="([^"]*)")?\]/g

/**
 * Is the selector in the subset of OBSERVE.md section 5.1? A selector outside it matches no
 * element, so the dashboard form refuses it.
 */
export function isUnmaskSelector(selector: string): boolean {
  return selector !== '' && SELECTOR.test(selector)
}

/** Does an element match one compound selector of the subset (OBSERVE.md section 5.1)? */
function matches(selector: string, element: ReplayElement): boolean {
  const m = SELECTOR.exec(selector)
  if (!m || selector === '') return false
  const [, tag, parts = ''] = m
  if (tag !== undefined && asciiLower(tag) !== asciiLower(element.tag)) return false
  const { attrs } = element
  return [...parts.matchAll(PART)].every(([, id, cls, attr, value]) => {
    if (id !== undefined) return attrs.id === id
    if (cls !== undefined) return (attrs.class ?? '').split(/[ \t\n\f\r]+/).includes(cls)
    if (!Object.hasOwn(attrs, attr!)) return false
    return value === undefined || attrs[attr!] === value
  })
}

/** Does replay always mask this element: a password input, or a card field? */
function alwaysMasked(element: ReplayElement): boolean {
  const { attrs } = element
  if (asciiLower(element.tag) === 'input' && asciiLower(attrs.type ?? '') === 'password') {
    return true
  }
  return (attrs.autocomplete ?? '').startsWith('cc-')
}

/** Must replay mask the text and value of the last element of `path`? */
export function replayMasked(unmask: string[], path: ReplayElement[]): boolean {
  const element = path.at(-1)
  if (!element || alwaysMasked(element)) return true
  for (const e of [...path].reverse()) {
    if (Object.hasOwn(e.attrs, 'data-benchdog-mask')) return true
    if (Object.hasOwn(e.attrs, 'data-benchdog-unmask') || unmask.some(s => matches(s, e))) {
      return false
    }
  }
  return true
}

// ---- Issue fingerprints (OBSERVE.md section 6) ----

/** One stack frame, innermost first. */
export interface IssueFrame {
  function?: string
  module?: string
  file?: string
  line?: number
  column?: number
  inApp?: boolean
}

/** A structured error, after the SDK parsed its stack and the server applied source maps. */
export interface IssueError {
  type?: string
  message?: string
  frames?: IssueFrame[]
}

const normalFile = (file: string): string =>
  file
    .replace(/[?#].*$/s, '')
    .replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/]*/, '')
    .replace(/[.-][0-9a-f]{8,}(?=\.[^./]+$)/, '')

const normalMessage = (message: string): string =>
  message
    .replace(
      /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g,
      '<uuid>',
    )
    .replace(/[0-9a-f]{8,}/g, '<hex>')
    .replace(/[0-9]+/g, '<n>')

/** The first five frames of the app, or of all the frames when none is of the app. */
function topFrames(all: NonNullable<IssueError['frames']>): NonNullable<IssueError['frames']> {
  const inApp = all.filter(f => f.inApp === true)
  return (inApp.length > 0 ? inApp : all).slice(0, 5)
}

function frameLine(f: NonNullable<IssueError['frames']>[number]): string {
  const where = f.module ?? (typeof f.file === 'string' ? normalFile(f.file) : '?')
  return `${where}|${f.function ?? '?'}`
}

/** The text that the fingerprint hashes (OBSERVE.md section 6). */
export function fingerprintText(error: IssueError): string {
  const frames = topFrames(error.frames ?? [])
  const lines = frames.length > 0 ? frames.map(frameLine) : [normalMessage(error.message ?? '')]
  return [error.type ?? 'Error', ...lines].join('\n')
}

/** The issue fingerprint: the lowercase hex SHA-256 of {@link fingerprintText}. */
export async function fingerprint(error: IssueError): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    encoder.encode(fingerprintText(error)),
  )
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

// ---- Event records (OBSERVE.md section 8) ----

/** The input of {@link eventRecord}. */
export interface EventInput {
  name: string
  properties: Record<string, unknown>
  /** ISO 8601 in UTC, with milliseconds at most. */
  time: string
  actor: string | null
  anonymousId: string | null
  session: string | null
}

/** An OTLP `AnyValue`. */
export type OtlpAnyValue =
  | { stringValue: string }
  | { boolValue: boolean }
  | { intValue: string }
  | { doubleValue: number }
  | { arrayValue: { values: OtlpAnyValue[] } }
  | { kvlistValue: { values: OtlpAttribute[] } }
  | Record<string, never>

/** An OTLP `KeyValue`. */
export interface OtlpAttribute {
  key: string
  value: OtlpAnyValue
}

/** The OTLP log record of an event. */
export interface EventRecord {
  timeUnixNano: string
  eventName: string
  attributes: OtlpAttribute[]
}

/** A JSON value as an OTLP `AnyValue` (OBSERVE.md section 8, step 4). */
export function otlpValue(value: unknown): OtlpAnyValue {
  if (typeof value === 'string') return { stringValue: value }
  if (typeof value === 'boolean') return { boolValue: value }
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? { intValue: String(value) } : { doubleValue: value }
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(otlpValue) } }
  if (isObject(value)) return { kvlistValue: { values: otlpAttributes(value) } }
  return {}
}

/** An object as OTLP attributes, sorted by key in UTF-16 code unit order. */
export function otlpAttributes(object: Record<string, unknown>): OtlpAttribute[] {
  return Object.keys(object)
    .sort(byCodeUnit)
    .map(key => ({ key, value: otlpValue(object[key]) }))
}

/** The OTLP log record of an event (OBSERVE.md section 8). */
export function eventRecord(event: EventInput): EventRecord {
  const ms = Date.parse(event.time)
  if (Number.isNaN(ms)) throw new RangeError(`Not an ISO 8601 time: ${event.time}`)
  const attributes: Record<string, unknown> = { ...event.properties }
  if (event.actor !== null) attributes['user.id'] = event.actor
  if (event.anonymousId !== null) attributes['benchdog.anonymous_id'] = event.anonymousId
  if (event.session !== null) attributes['session.id'] = event.session
  return {
    timeUnixNano: `${BigInt(ms) * 1_000_000n}`,
    eventName: event.name,
    attributes: otlpAttributes(attributes),
  }
}
