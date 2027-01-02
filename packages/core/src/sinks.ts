import { encoder } from './text.js'
import type { AuditEntry } from './audit.js'
import type { FlagStore } from './store.js'

/** A place that each new audit entry goes to: a webhook, a chat, a log service. */
export interface AuditSink {
  send(entry: AuditEntry): Promise<void>
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>

/** A store that sends each new audit entry to the sinks, after the write. */
export interface SinkedStore extends FlagStore {
  /** Resolves when each sink has finished with the entries so far. */
  flushSinks(): Promise<void>
}

/**
 * Sends each audit entry to the sinks after its write. A sink that fails does not fail the
 * write: the error goes to `onError`. Wrap the store that every writer uses (the API, the
 * scheduler, your code), so each change reaches the sinks.
 */
export function withAuditSinks(
  store: FlagStore,
  sinks: AuditSink[],
  options: { onError?: (error: unknown, entry: AuditEntry) => void } = {},
): SinkedStore {
  const pending = new Set<Promise<void>>()
  return {
    capabilities: store.capabilities,
    load: environment => store.load(environment),
    version: environment => store.version(environment),
    auditLog: environment => store.auditLog(environment),
    async write(environment, change, audit) {
      const entry = await store.write(environment, change, audit)
      for (const sink of sinks) {
        // The async function turns a synchronous throw of `send` into a rejection.
        const job = (async () => sink.send(entry))()
          .catch(error => options.onError?.(error, entry))
          .finally(() => pending.delete(job))
        pending.add(job)
      }
      return entry
    },
    async flushSinks() {
      await Promise.all([...pending])
    },
  }
}

const post = async (
  fetch: Fetch,
  url: string,
  body: string,
  headers: Record<string, string> = {},
) => {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  })
  if (!response.ok) throw new Error(`Benchdog: POST ${url} failed with ${response.status}`)
}

const defaultFetch: Fetch = (url, init) => globalThis.fetch(url, init)
const hmac = async (secret: string, body: string): Promise<string> => {
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const mac = await globalThis.crypto.subtle.sign('HMAC', key, encoder.encode(body))
  return Array.from(new Uint8Array(mac), b => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Posts each entry as JSON, with `x-benchdog-signature: sha256=<hex>`: the HMAC-SHA256 of the
 * body with the secret. The receiver checks it with {@link verifyWebhookSignature}.
 */
export function webhookSink(options: { url: string; secret: string; fetch?: Fetch }): AuditSink {
  const fetch = options.fetch ?? defaultFetch
  return {
    async send(entry) {
      const body = JSON.stringify(entry)
      await post(fetch, options.url, body, {
        'x-benchdog-signature': `sha256=${await hmac(options.secret, body)}`,
      })
    },
  }
}

/** The `x-benchdog-signature` value of a body: `sha256=<hex>` of HMAC-SHA256 with the secret. */
export async function signWebhook(body: string, secret: string): Promise<string> {
  return `sha256=${await hmac(secret, body)}`
}

/** Checks a webhook signature in constant time. */
export async function verifyWebhookSignature(
  body: string,
  signature: string,
  secret: string,
): Promise<boolean> {
  const expected = `sha256=${await hmac(secret, body)}`
  if (signature.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i)
  return diff === 0
}

/** One line for a person: who, what, where, why. */
export function describeEntry(entry: AuditEntry): string {
  const who = entry.actor.name ?? entry.actor.id
  const what = entry.flag ?? entry.segment ?? ''
  const why = entry.reason ? `. Reason: ${entry.reason}` : ''
  return `${who}: ${entry.action} ${what} in ${entry.environment}${why}`
}

/** Posts a short message to a Slack incoming webhook. */
export function slackSink(options: { webhookUrl: string; fetch?: Fetch }): AuditSink {
  const fetch = options.fetch ?? defaultFetch
  return {
    send: entry => post(fetch, options.webhookUrl, JSON.stringify({ text: describeEntry(entry) })),
  }
}

/** Posts a short message to a Microsoft Teams incoming webhook. */
export function teamsSink(options: { webhookUrl: string; fetch?: Fetch }): AuditSink {
  const fetch = options.fetch ?? defaultFetch
  return {
    send: entry => post(fetch, options.webhookUrl, JSON.stringify({ text: describeEntry(entry) })),
  }
}

/** Posts the raw entry to a log service (Datadog, an S3 gateway, your own endpoint). */
export function httpSink(options: {
  url: string
  headers?: Record<string, string>
  fetch?: Fetch
}): AuditSink {
  const fetch = options.fetch ?? defaultFetch
  return { send: entry => post(fetch, options.url, JSON.stringify(entry), options.headers) }
}

const CSV_COLUMNS = [
  'seq',
  'at',
  'environment',
  'flag',
  'segment',
  'action',
  'actor',
  'source',
  'reason',
  'hash',
] as const

/**
 * One CSV cell (RFC 4180). A text that a spreadsheet reads as a formula gets a `'` before it, so
 * the spreadsheet shows the text and does not run it. A number stays as it is.
 */
export function csvCell(value: unknown): string {
  const raw = value === undefined || value === null ? '' : String(value)
  const text = typeof value === 'string' && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

/** The entries as CSV (RFC 4180). The actor column has the name, or the id. */
export function auditCsv(entries: readonly AuditEntry[]): string {
  const rows = entries.map(e =>
    CSV_COLUMNS.map(column =>
      csvCell(column === 'actor' ? (e.actor.name ?? e.actor.id) : e[column]),
    ).join(','),
  )
  return [CSV_COLUMNS.join(','), ...rows].join('\r\n')
}
