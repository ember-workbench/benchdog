/**
 * The OTLP/HTTP JSON shapes that Benchdog reads, and the conversion to the flat string maps of
 * the ClickHouse exporter. Only the fields that Benchdog uses are here.
 */

/** An OTLP `AnyValue`. `intValue` is a string in OTLP JSON, because it is 64 bits. */
export interface OtlpValue {
  stringValue?: string
  boolValue?: boolean
  intValue?: string | number
  doubleValue?: number
  bytesValue?: string
  arrayValue?: { values?: OtlpValue[] }
  kvlistValue?: { values?: OtlpKeyValue[] }
}

export interface OtlpKeyValue {
  key: string
  value?: OtlpValue
}

export interface OtlpResource {
  attributes?: OtlpKeyValue[]
}

export interface OtlpScope {
  name?: string
  version?: string
  attributes?: OtlpKeyValue[]
}

export interface OtlpLogRecord {
  timeUnixNano?: string
  observedTimeUnixNano?: string
  severityNumber?: number
  severityText?: string
  body?: OtlpValue
  attributes?: OtlpKeyValue[]
  traceId?: string
  spanId?: string
  flags?: number
  eventName?: string
}

export interface OtlpSpan {
  traceId: string
  spanId: string
  parentSpanId?: string
  traceState?: string
  name: string
  /** 0 unspecified, 1 internal, 2 server, 3 client, 4 producer, 5 consumer. */
  kind?: number
  startTimeUnixNano: string
  endTimeUnixNano: string
  attributes?: OtlpKeyValue[]
  events?: { timeUnixNano: string; name: string; attributes?: OtlpKeyValue[] }[]
  links?: { traceId: string; spanId: string; traceState?: string; attributes?: OtlpKeyValue[] }[]
  /** 0 unset, 1 ok, 2 error. */
  status?: { code?: number; message?: string }
}

/** The body of `POST /v1/logs`. */
export interface OtlpLogsRequest {
  resourceLogs: {
    resource?: OtlpResource
    scopeLogs?: { scope?: OtlpScope; logRecords?: OtlpLogRecord[] }[]
  }[]
}

/** The body of `POST /v1/traces`. */
export interface OtlpTracesRequest {
  resourceSpans: {
    resource?: OtlpResource
    scopeSpans?: { scope?: OtlpScope; spans?: OtlpSpan[] }[]
  }[]
}

/** The JSON value of an array or a list of an OTLP value, or `null` for neither. */
function otlpComposite(value: OtlpValue): unknown {
  if (value.arrayValue) return (value.arrayValue.values ?? []).map(otlpJson)
  if (!value.kvlistValue) return null
  return Object.fromEntries(
    (value.kvlistValue.values ?? []).map(kv => [kv.key, otlpJson(kv.value)]),
  )
}

/** The JSON value of an OTLP value. */
export function otlpJson(value: OtlpValue | undefined): unknown {
  if (!value) return null
  if (value.stringValue !== undefined) return value.stringValue
  if (value.boolValue !== undefined) return value.boolValue
  if (value.intValue !== undefined) return Number(value.intValue)
  if (value.doubleValue !== undefined) return value.doubleValue
  if (value.bytesValue !== undefined) return value.bytesValue
  return otlpComposite(value)
}

/** The string of a value, as the ClickHouse exporter writes it in a `Map(String, String)`. */
export function otlpString(value: OtlpValue | undefined): string {
  if (!value) return ''
  if (value.stringValue !== undefined) return value.stringValue
  if (value.intValue !== undefined) return String(value.intValue)
  const json = otlpJson(value)
  return typeof json === 'object' && json !== null ? JSON.stringify(json) : String(json ?? '')
}

/** The attributes as a flat map of strings, as the ClickHouse exporter writes them. */
export function otlpAttributes(list: OtlpKeyValue[] | undefined): Record<string, string> {
  return Object.fromEntries((list ?? []).map(kv => [kv.key, otlpString(kv.value)]))
}

/** Unix nanoseconds (a decimal string) as ISO 8601 with 9 fraction digits. */
export function nanosToIso(nanos: string | bigint): string {
  const n = BigInt(nanos)
  const seconds = n / 1_000_000_000n
  const fraction = (n % 1_000_000_000n).toString().padStart(9, '0')
  return `${new Date(Number(seconds) * 1000).toISOString().slice(0, 19)}.${fraction}Z`
}

/** ISO 8601 as Unix nanoseconds. ISO has milliseconds at most, which is enough for a query. */
export function isoToNanos(iso: string): bigint {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) throw new RangeError(`Not an ISO 8601 time: ${iso}`)
  return BigInt(ms) * 1_000_000n
}

/** The span kind names of the ClickHouse exporter. */
export const SPAN_KINDS = ['Unspecified', 'Internal', 'Server', 'Client', 'Producer', 'Consumer']

/** The status code names of the ClickHouse exporter. */
export const STATUS_CODES = ['Unset', 'Ok', 'Error']

/** The resource attribute that names the Benchdog environment of a record. */
export const ENVIRONMENT_ATTRIBUTE = 'deployment.environment.name'
