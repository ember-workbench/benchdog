// The shop of the live demo: its services, and a writer that collects their spans, their logs and
// their events before they go into the Observe store.
import { eventRecord, otlpAttributes } from '@benchdog-ts/core'
import type { MemoryObserveStore, OtlpLogRecord, OtlpSpan } from '@benchdog-ts/observe'

export const ENV = 'staging'
export const MIN = 60_000
export const HOUR = 60 * MIN
export const DAY = 24 * HOUR
/** Release 1.2 of the web app and the API goes out 3 days ago. */
export const DEPLOY_AGO = 3 * DAY

const ns = (ms: number) => `${BigInt(Math.round(ms)) * 1_000_000n}`

/** Mulberry32: a small seeded generator, so that each load makes the same data. */
export function generator(seed: number) {
  let a = seed
  const next = () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    hex: (bytes: number) =>
      Array.from({ length: bytes * 2 }, () => Math.floor(next() * 16).toString(16)).join(''),
    /** A normal value (Box-Muller). */
    normal: (mean: number, sd: number) =>
      mean + sd * Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()),
  }
}

export type Service = 'shop-web' | 'shop-api' | 'shop-worker' | 'shop-recs' | 'shop-notify'

const LANGUAGE: Record<Service, string> = {
  'shop-web': 'webjs',
  'shop-api': 'ruby',
  'shop-worker': 'ruby',
  'shop-recs': 'python',
  'shop-notify': 'nodejs',
}

/** The OTLP resource of a service and its release. */
const resource = (key: string) => {
  const [service, version] = key.split(' ') as [Service, string]
  return {
    attributes: otlpAttributes({
      'service.name': service,
      'service.version': version,
      'deployment.environment.name': ENV,
      'telemetry.sdk.language': LANGUAGE[service],
    }),
  }
}

/** Collects the log records and the spans of each resource (a service and its release). */
function batches(now: number) {
  const logs = new Map<string, OtlpLogRecord[]>()
  const spans = new Map<string, OtlpSpan[]>()
  // The web app and the API run 1.2 after the deploy, else 1.1. The other services run 1.0.
  const key = (service: Service, at: number) =>
    service === 'shop-web' || service === 'shop-api'
      ? `${service} ${at > now - DEPLOY_AGO ? '1.2' : '1.1'}`
      : `${service} 1.0`
  const add = <T>(map: Map<string, T[]>, k: string, item: T) => {
    const list = map.get(k)
    if (list) list.push(item)
    else map.set(k, [item])
  }
  return {
    log: (service: Service, at: number, record: OtlpLogRecord) =>
      add(logs, key(service, at), { timeUnixNano: ns(at), ...record }),
    span: (service: Service, span: OtlpSpan) =>
      add(spans, key(service, Number(BigInt(span.startTimeUnixNano) / 1_000_000n)), span),
    into(store: MemoryObserveStore) {
      store.ingestLogs({
        resourceLogs: [...logs].map(([k, logRecords]) => ({
          resource: resource(k),
          scopeLogs: [{ scope: { name: 'benchdog' }, logRecords }],
        })),
      })
      store.ingestTraces({
        resourceSpans: [...spans].map(([k, list]) => ({
          resource: resource(k),
          scopeSpans: [{ scope: { name: 'benchdog' }, spans: list }],
        })),
      })
    },
  }
}

const SEVERITY = { DEBUG: 5, INFO: 9, WARN: 13, ERROR: 17 } as const
type Level = keyof typeof SEVERITY

const KIND = { internal: 1, server: 2, client: 3, producer: 4, consumer: 5 } as const

/** The code origin attributes of a span or a log record (OBSERVE.md section 11.1). */
export const code = (fn: string, file: string, line: number) => ({
  'code.function.name': fn,
  'code.file.path': file,
  'code.line.number': line,
})

export interface SpanInput {
  service: Service
  name: string
  kind: keyof typeof KIND
  start: number
  ms: number
  parent?: string
  error?: string
  attributes?: Record<string, unknown>
}

/** The span and the trace of a log record. */
export interface TraceRef {
  traceId: string
  spanId: string
}

interface LogInput {
  service: Service
  at: number
  level: Level
  body: string
  trace?: TraceRef
  attributes?: Record<string, unknown>
}

interface EventInput {
  name: string
  at: number
  properties: Record<string, unknown>
  who: { actor?: string; anonymousId?: string; session?: string }
}

/** Writes the data of the shop. `rand` is the one generator of the random data, in one order. */
export class Shop {
  readonly rand = generator(20261204)
  readonly out: ReturnType<typeof batches>

  constructor(readonly now: number) {
    this.out = batches(now)
  }

  /** Adds a span with a random id. Gives the id. */
  span(traceId: string, s: SpanInput): string {
    return this.fixedSpan(this.rand.hex(8), s, traceId)
  }

  /** Adds a span with an id of its own, so the random data stays the same. Gives the id. */
  fixedSpan(spanId: string, s: SpanInput, traceId: string): string {
    this.out.span(s.service, {
      traceId,
      spanId,
      ...(s.parent ? { parentSpanId: s.parent } : {}),
      name: s.name,
      kind: KIND[s.kind],
      startTimeUnixNano: ns(s.start),
      endTimeUnixNano: ns(s.start + s.ms),
      attributes: otlpAttributes(s.attributes ?? {}),
      ...(s.error ? { status: { code: 2, message: s.error } } : {}),
    })
    return spanId
  }

  log({ service, at, level, body, trace, attributes = {} }: LogInput): void {
    this.out.log(service, at, {
      severityText: level,
      severityNumber: SEVERITY[level],
      body: { stringValue: body },
      ...(trace ?? {}),
      attributes: otlpAttributes(attributes),
    })
  }

  event({ name, at, properties, who }: EventInput): void {
    this.out.log('shop-web', at, {
      ...eventRecord({
        name,
        properties,
        time: new Date(at).toISOString(),
        actor: who.actor ?? null,
        anonymousId: who.anonymousId ?? null,
        session: who.session ?? null,
      }),
    })
  }
}
