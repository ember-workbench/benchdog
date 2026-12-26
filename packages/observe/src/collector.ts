import { DETECTORS, MASK } from '@benchdog-ts/core'
import { REJECT_ATTRIBUTE, REPLAY_EVENT } from '@benchdog-ts/core'
import type { Detector, EventSchema, EventType, EventsFile, ObserveRules } from '@benchdog-ts/core'
import { stringify } from 'yaml'

/** Options for {@link collectorConfig}. */
export interface CollectorOptions {
  /** The ClickHouse native endpoint, for example `tcp://clickhouse:9000`. */
  clickhouse: { endpoint: string; database?: string; username?: string; password?: string }
  /** The Observe rules. The Collector applies the redaction rules again (OBSERVE.md 4). */
  rules?: ObserveRules
  /** The events file. The Collector sends the events that fail it to `bd_event_rejects`. */
  events?: EventsFile | null
  sampling?: {
    /** The percentage of the other traces that the Collector keeps. Default 10. */
    keepPercent?: number
    /** A trace with a span this slow (or slower) is kept. Default 2000. */
    slowMs?: number
  }
  /**
   * An extra sink for the log records (not the events, rejects or replays). ClickHouse stays the
   * store that the dashboard reads. With a `username`, the exporter signs in with basic auth.
   */
  opensearch?: OpenSearchSink
  /** The OTLP receiver addresses. Default `0.0.0.0:4317` (gRPC) and `0.0.0.0:4318` (HTTP). */
  otlp?: { grpc?: string; http?: string; corsOrigins?: string[] }
}

/** The OpenSearch log sink of {@link CollectorOptions}. */
export interface OpenSearchSink {
  /** The OpenSearch HTTP endpoint, for example `http://opensearch:9200`. */
  endpoint: string
  /** The prefix of the daily log index (`<index>-yyyy.MM.dd`). Default `benchdog-logs`. */
  index?: string
  username?: string
  password?: string
}

/** A pipeline of the Collector service. */
export interface CollectorPipeline {
  receivers: string[]
  processors: string[]
  exporters: string[]
}

/** The Collector config, as an object. `collectorYaml` writes it as YAML. */
export interface CollectorConfig {
  receivers: Record<string, unknown>
  connectors: Record<string, unknown>
  processors: Record<string, unknown>
  exporters: Record<string, unknown>
  extensions?: Record<string, unknown>
  service: { extensions?: string[]; pipelines: Record<string, CollectorPipeline> }
}

/** The config of `collector/otelcol.yaml`, which docker compose uses. */
export const COMPOSE_COLLECTOR: CollectorOptions = {
  clickhouse: {
    endpoint: 'tcp://clickhouse:9000',
    database: 'benchdog',
    username: '${env:CLICKHOUSE_USER}',
    password: '${env:CLICKHOUSE_PASSWORD}',
  },
}

/** The config of `collector/otelcol.opensearch.yaml`: docker compose with the OpenSearch sink. */
export const COMPOSE_COLLECTOR_OPENSEARCH: CollectorOptions = {
  ...COMPOSE_COLLECTOR,
  opensearch: { endpoint: 'http://opensearch:9200' },
}

/** The extension that signs the OpenSearch exporter in with basic auth. */
const OPENSEARCH_AUTH = 'basicauth/opensearch'

/** The exporter and the extensions of the OpenSearch log sink, or nothing with no sink. */
function openSearchSink(sink: OpenSearchSink | undefined): {
  exporters: Record<string, unknown>
  extensions: Record<string, unknown>
} {
  if (!sink) return { exporters: {}, extensions: {} }
  const auth = sink.username !== undefined
  return {
    exporters: {
      opensearch: {
        http: {
          endpoint: sink.endpoint,
          ...(auth ? { auth: { authenticator: OPENSEARCH_AUTH } } : {}),
        },
        logs_index: sink.index ?? 'benchdog-logs',
        logs_index_time_format: 'yyyy.MM.dd',
      },
    },
    extensions: auth
      ? {
          [OPENSEARCH_AUTH]: {
            client_auth: { username: sink.username, password: sink.password ?? '' },
          },
        }
      : {},
  }
}

/** The smallest key of the `hmac-sha256` hash of the Collector `redaction` processor. */
const MIN_HMAC_KEY_BYTES = 32

/**
 * A pattern for RE2 (Go), which has no lookaround. It removes each lookbehind and lookahead
 * group. The result matches each string that the pattern matches, and can match more. Thus the
 * Collector can redact more than the SDKs, but never less.
 */
export function re2Pattern(pattern: string): string {
  let out = ''
  let i = 0
  let inClass = false
  while (i < pattern.length) {
    const c = pattern[i]!
    if (c === '\\') {
      out += pattern.slice(i, i + 2)
      i += 2
      continue
    }
    if (inClass) {
      if (c === ']') inClass = false
      out += c
      i += 1
      continue
    }
    if (c === '[') {
      inClass = true
      out += c
      i += 1
      continue
    }
    if (/^\(\?<?[=!]/.test(pattern.slice(i, i + 4))) {
      i = groupEnd(pattern, i)
      continue
    }
    out += c
    i += 1
  }
  return out
}

const PARENTHESIS = new Map([
  ['(', 1],
  [')', -1],
])

/** The index after the `)` that closes the group that starts at `start`. */
function groupEnd(pattern: string, start: number): number {
  let depth = 0
  let inClass = false
  for (let i = start; i < pattern.length; i++) {
    const c = pattern[i]!
    if (c === '\\') i += 1
    else if (inClass) inClass = c !== ']'
    else if (c === '[') inClass = true
    else depth += PARENTHESIS.get(c) ?? 0
    if (depth === 0) return i + 1
  }
  return pattern.length
}

/** A text as an OTTL string. */
const ottlString = (text: string) => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

const escapeRe2 = (text: string): string => text.replace(/[\\.*+?()[\]{}|^$]/g, '\\$&')

/**
 * The key regex of a key rule: the key, or the key after a `.`, in any letter case. After
 * `flatten`, a nested value of the key is `<key>.<path>`, so the regex also matches the keys
 * under the key.
 */
const keyPattern = (keys: string[]): string =>
  `(?i)^(?:.*\\.)?(?:${keys.map(escapeRe2).join('|')})(?:\\..*)?$`

const DETECTOR_ORDER = Object.keys(DETECTORS) as Detector[]

interface Redaction {
  processors: Record<string, unknown>
  names: string[]
}

/**
 * Compiles the redaction rules for the Collector. The Collector cannot do all that the SDKs do:
 *
 * - The `transform` processor flattens nested maps and lists first (`a.b.0.c`), so ClickHouse
 *   has flat keys, and the key rules find nested keys.
 * - A key `drop` is exact: `delete_matching_keys` of the `transform` processor.
 * - A key `mask` or `hash`, and a value `mask` or `hash`, use the `redaction` processor. Its
 *   `hmac-sha256` is the hash of OBSERVE.md 4.2, so a string gives the same hash. It needs a salt
 *   of 32 bytes or more.
 * - A value `drop` masks the value: OTTL cannot remove a map key by its value.
 * - Detectors lose their lookaround (see {@link re2Pattern}), and `card` has no Luhn check.
 * - A key `hash` of a number hashes the Go string of the number, not its canonical JSON. A key
 *   `mask` or `hash` of a map or a list applies to each flat key under it.
 *
 * The SDKs apply the exact rules before the data leaves the process. The Collector is the second
 * line, for data from apps with no Benchdog SDK.
 */
function compileRedaction(rules: ObserveRules | undefined): Redaction {
  const { dropKeys, keyPatterns, values } = redactionTargets(rules?.redact ?? [])
  const processors: Record<string, unknown> = { 'transform/benchdog': transformProcessor(dropKeys) }
  const names = ['transform/benchdog']
  if (keyPatterns.hash.length + values.hash.length > 0) {
    processors['redaction/benchdog_hash'] = hashProcessor(
      blockedPatterns(keyPatterns.hash, values.hash),
      rules?.salt ?? '',
    )
    names.push('redaction/benchdog_hash')
  }
  if (keyPatterns.mask.length + values.mask.length > 0) {
    processors['redaction/benchdog_mask'] = {
      ...blockedPatterns(keyPatterns.mask, values.mask),
      masking_string: MASK,
      summary: 'silent',
    }
    names.push('redaction/benchdog_mask')
  }
  return { processors, names }
}

type RedactAction = 'hash' | 'mask'
type RedactRule = NonNullable<ObserveRules['redact']>[number]

/** The key patterns and the value patterns of each action, and the keys that a rule drops. */
function redactionTargets(list: RedactRule[]) {
  const dropKeys = list.filter(r => r.keys && r.action === 'drop').flatMap(r => r.keys!)
  const keyPatterns: Record<RedactAction, string[]> = { hash: [], mask: [] }
  const values: Record<RedactAction, string[]> = { hash: [], mask: [] }
  for (const rule of list) {
    const target = rule.action === 'hash' ? 'hash' : 'mask'
    if (!rule.keys) values[target].push(...valuePatterns(rule))
    else if (rule.action !== 'drop') keyPatterns[target].push(keyPattern(rule.keys))
  }
  return { dropKeys, keyPatterns, values }
}

/** The RE2 patterns of a value rule: its pattern, or the patterns of its detectors. */
function valuePatterns(rule: RedactRule): string[] {
  if (rule.pattern !== undefined) return [re2Pattern(rule.pattern)]
  return DETECTOR_ORDER.filter(d => rule.detect!.includes(d)).map(name =>
    re2Pattern(DETECTORS[name]),
  )
}

/**
 * The `transform` processor. It runs `flatten` first: the redaction processor and
 * `delete_matching_keys` see only the top level. After it, `{ "user": { "password": "x" } }`
 * is `user.password`, which a key rule finds.
 */
function transformProcessor(dropKeys: string[]) {
  const statements = (target: string) => [
    `flatten(${target})`,
    ...(dropKeys.length > 0
      ? [`delete_matching_keys(${target}, ${ottlString(keyPattern(dropKeys))})`]
      : []),
  ]
  const group = (context: string) => [
    { context: 'resource', statements: statements('resource.attributes') },
    { context, statements: statements(`${context}.attributes`) },
  ]
  return {
    error_mode: 'ignore',
    trace_statements: group('span'),
    log_statements: group('log'),
    metric_statements: group('datapoint'),
  }
}

/** The part of a `redaction` processor that names its key patterns and its value patterns. */
const blockedPatterns = (keys: string[], values: string[]) => ({
  allow_all_keys: true,
  ...(keys.length ? { blocked_key_patterns: keys } : {}),
  ...(values.length ? { blocked_values: values } : {}),
})

/** The hash `redaction` processor. The hash needs a salt of 32 bytes or more. */
function hashProcessor(blocked: Record<string, unknown>, salt: string) {
  const bytes = new TextEncoder().encode(salt).length
  if (bytes < MIN_HMAC_KEY_BYTES) {
    throw new Error(
      `The Collector hash (hmac-sha256) needs a salt of ${MIN_HMAC_KEY_BYTES} bytes or more. The salt has ${bytes} bytes.`,
    )
  }
  return { ...blocked, hash_function: 'hmac-sha256', hmac_key: salt, summary: 'silent' }
}

const pointer = (name: string) => `/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`
const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

const IS: Record<EventType, string[]> = {
  string: ['IsString'],
  number: ['IsInt', 'IsDouble'],
  integer: ['IsInt'],
  boolean: ['IsBool'],
  null: [],
  array: ['IsList'],
  object: ['IsMap'],
}

const ottlLiteral = (value: string | number | boolean | null) =>
  value === null ? 'nil' : typeof value === 'string' ? ottlString(value) : String(value)

const setReject = (reason: string, condition: string) =>
  `set(log.attributes["${REJECT_ATTRIBUTE}"], ${ottlString(reason)}) where ${condition}`

/** The statement for an event name that the events file does not have. */
function unknownEventCheck(names: string[]): string {
  const known = names.map(n => `log.event_name == ${ottlString(n)}`).join(' or ')
  return setReject(
    'UNKNOWN_EVENT ',
    `log.event_name != "" and log.event_name != "${REPLAY_EVENT}"${names.length ? ` and not (${known})` : ''}`,
  )
}

/** The statements for one property of an event: it is required, has a type, or has an enum. */
function propertyChecks(
  is: string,
  prop: string,
  schema: EventSchema,
  required: Set<string>,
): string[] {
  const a = `log.attributes[${ottlString(prop)}]`
  const sub = schema.properties?.[prop]
  const statements: string[] = []
  if (required.has(prop)) {
    statements.push(setReject(`REQUIRED ${pointer(prop)}`, `${is} and ${a} == nil`))
  }
  const checks = (sub?.type === undefined ? [] : [sub.type].flat()).flatMap(t => IS[t])
  // A null value is no attribute, so the `!= nil` guard lets it through.
  if (checks.length > 0) {
    const any = checks.map(f => `${f}(${a})`).join(' or ')
    statements.push(setReject(`TYPE ${pointer(prop)}`, `${is} and ${a} != nil and not (${any})`))
  }
  if (sub?.enum) {
    const any = sub.enum.map(v => `${a} == ${ottlLiteral(v)}`).join(' or ')
    statements.push(setReject(`ENUM ${pointer(prop)}`, `${is} and ${a} != nil and not (${any})`))
  }
  return statements
}

/** The statements for one event name of the events file, for its properties in order. */
function eventNameChecks(name: string, schema: EventSchema): string[] {
  const is = `log.event_name == ${ottlString(name)} and log.attributes["${REJECT_ATTRIBUTE}"] == nil`
  // A Set, as before: a `required` that is a text gives its characters.
  const required = new Set(schema.required ?? [])
  const props = [...new Set([...Object.keys(schema.properties ?? {}), ...required])]
  return props.sort(byCodeUnit).flatMap(prop => propertyChecks(is, prop, schema, required))
}

/**
 * The statements that mark a rejected event (OBSERVE.md section 8.1): each one sets the log
 * attribute `benchdog.reject` to `<code> <path>`, if no statement before it set it. Only the top
 * level: OTTL cannot walk a map.
 */
function eventChecks(events: EventsFile): string[] {
  const names = Object.keys(events.events).sort(byCodeUnit)
  return [
    unknownEventCheck(names),
    ...names.flatMap(name => eventNameChecks(name, events.events[name]!)),
  ]
}

/** The `exporter` section of the ClickHouse exporters: the same options, and the `extra` ones. */
function clickhouseExporter(options: CollectorOptions['clickhouse']) {
  const { database = 'benchdog', endpoint, username, password } = options
  return (extra: Record<string, unknown> = {}) => ({
    endpoint,
    database,
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
    create_schema: false,
    ...extra,
    // ClickHouse wants fewer, larger inserts.
    sending_queue: { batch: { flush_timeout: '5s', min_size: 10000 } },
  })
}

/** The OTLP receiver, with the CORS options of the HTTP endpoint when there are origins. */
function otlpReceiver(otlp: CollectorOptions['otlp']) {
  const http: Record<string, unknown> = { endpoint: otlp?.http ?? '0.0.0.0:4318' }
  if (otlp?.corsOrigins?.length) {
    http.cors = {
      allowed_origins: otlp.corsOrigins,
      // The RUM SDK sends OTLP JSON: a browser asks for `content-type` in the preflight.
      allowed_headers: ['content-type', 'traceparent', 'tracestate', 'baggage'],
    }
  }
  return { otlp: { protocols: { grpc: { endpoint: otlp?.grpc ?? '0.0.0.0:4317' }, http } } }
}

/** The routing connector: replay chunks, rejected events and events go to their own pipelines. */
const routingConnector = () => ({
  'routing/events': {
    default_pipelines: ['logs/otel'],
    table: [
      {
        context: 'log',
        condition: `log.event_name == "${REPLAY_EVENT}"`,
        pipelines: ['logs/replays'],
      },
      {
        context: 'log',
        condition: `log.attributes["${REJECT_ATTRIBUTE}"] != nil`,
        pipelines: ['logs/rejects'],
      },
      { context: 'log', condition: 'log.event_name != ""', pipelines: ['logs/events'] },
    ],
  },
})

/** The tail sampling processor: keep errors, slow traces and replay traces, and a share of the rest. */
function tailSampling(sampling: CollectorOptions['sampling']) {
  return {
    decision_wait: '10s',
    num_traces: 100000,
    expected_new_traces_per_sec: 1000,
    decision_cache: { sampled_cache_size: 500000, non_sampled_cache_size: 500000 },
    policies: [
      { name: 'errors', type: 'status_code', status_code: { status_codes: ['ERROR'] } },
      {
        name: 'slow',
        type: 'latency',
        latency: { threshold_ms: sampling?.slowMs ?? 2000 },
      },
      {
        name: 'replay',
        type: 'ottl_condition',
        ottl_condition: {
          error_mode: 'ignore',
          span: ['span.attributes["benchdog.replay"] == true'],
        },
      },
      {
        name: 'rest',
        type: 'probabilistic',
        probabilistic: { sampling_percentage: sampling?.keepPercent ?? 10 },
      },
    ],
  }
}

/**
 * The value with each `$` doubled in a text that the Collector would expand: it reads `$$` as one
 * `$`, and `${x}` as a variable. A salt that changes gives another hash than the SDKs.
 */
function escapeDollars<T>(value: T): T {
  if (typeof value === 'string')
    return (/\$[${]/.test(value) ? value.replaceAll('$', () => '$$') : value) as T
  if (Array.isArray(value)) return value.map(escapeDollars) as T
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, escapeDollars(v)])) as T
}

/** A pipeline that reads the routing connector and has no processor. */
const routedPipeline = (...exporters: string[]): CollectorPipeline => ({
  receivers: ['routing/events'],
  processors: [],
  exporters,
})

/**
 * The pipelines of the service: traces, metrics, logs, and the pipelines of the routing. The
 * `logSinks` get the log records of `logs/otel` too.
 */
function pipelines(
  redaction: string[],
  checkNames: string[],
  logSinks: string[],
): Record<string, CollectorPipeline> {
  return {
    traces: {
      receivers: ['otlp'],
      processors: ['memory_limiter', ...redaction, 'tail_sampling'],
      exporters: ['clickhouse'],
    },
    metrics: {
      receivers: ['otlp'],
      processors: ['memory_limiter', ...redaction],
      exporters: ['clickhouse'],
    },
    logs: {
      receivers: ['otlp'],
      processors: ['memory_limiter', ...checkNames, ...redaction],
      exporters: ['routing/events'],
    },
    'logs/otel': routedPipeline('clickhouse', ...logSinks),
    'logs/rejects': routedPipeline('clickhouse/rejects'),
    'logs/events': routedPipeline('clickhouse/events'),
    'logs/replays': routedPipeline('clickhouse/replays'),
  }
}

/**
 * The OTel Collector (contrib) config for Benchdog: OTLP in, the redaction rules, tail sampling,
 * and the ClickHouse exporter with `create_schema: false` on the Benchdog schema. Log records
 * with an event name go to `bd_events`, and the replay chunks go to `bd_replays`. With the
 * `opensearch` option, the other log records also go to OpenSearch.
 */
export function collectorConfig(options: CollectorOptions): CollectorConfig {
  const redaction = compileRedaction(options.rules)
  const exporter = clickhouseExporter(options.clickhouse)
  const sink = openSearchSink(options.opensearch)
  const extensionNames = Object.keys(sink.extensions)
  const checks: Record<string, unknown> = {}
  const checkNames: string[] = []
  if (options.events) {
    checks['transform/benchdog_events'] = {
      error_mode: 'ignore',
      log_statements: [{ context: 'log', statements: eventChecks(options.events) }],
    }
    checkNames.push('transform/benchdog_events')
  }
  return {
    receivers: otlpReceiver(options.otlp),
    connectors: routingConnector(),
    processors: {
      memory_limiter: { check_interval: '1s', limit_percentage: 80, spike_limit_percentage: 20 },
      ...escapeDollars(checks),
      ...escapeDollars(redaction.processors),
      tail_sampling: tailSampling(options.sampling),
    },
    exporters: {
      clickhouse: exporter(),
      'clickhouse/events': exporter({ logs_table_name: 'bd_events' }),
      'clickhouse/rejects': exporter({ logs_table_name: 'bd_event_rejects' }),
      'clickhouse/replays': exporter({ logs_table_name: 'bd_replays' }),
      ...sink.exporters,
    },
    ...(extensionNames.length ? { extensions: sink.extensions } : {}),
    service: {
      ...(extensionNames.length ? { extensions: extensionNames } : {}),
      pipelines: pipelines(redaction.names, checkNames, Object.keys(sink.exporters)),
    },
  }
}

/** {@link collectorConfig} as YAML, for the `--config` file of the Collector. */
export function collectorYaml(options: CollectorOptions): string {
  return `# The Benchdog OTel Collector config. collectorYaml() in @benchdog-ts/observe writes it.
# Do not change it by hand: \`benchdog collector-config\` writes it again with your rules.
${stringify(collectorConfig(options), { lineWidth: 0 })}`
}
