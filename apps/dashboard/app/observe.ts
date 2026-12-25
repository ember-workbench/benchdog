import { tracked } from '@glimmer/tracking'
import {
  DETECTORS,
  captureErrors,
  captureRules,
  checkPattern,
  isUnmaskSelector,
  redact,
} from '@benchdog-ts/core'
import type {
  AlertChannel,
  AlertCondition,
  AlertRule,
  Detector,
  EventsFile,
  Experiment,
  IssueState,
  ConsoleLevel,
  Metric,
  ObserveRules,
  RedactRule,
} from '@benchdog-ts/core'

/** The matcher of a redaction rule (OBSERVE.md section 4.1). */
export type MatcherKind = 'keys' | 'detect' | 'pattern'
export type RedactAction = 'drop' | 'mask' | 'hash'

export const DETECTOR_NAMES = Object.keys(DETECTORS) as Detector[]

/** One redaction rule, as a row of the form holds it. `value` is text: a list or a pattern. */
export class RuleRow {
  @tracked id: string
  @tracked kind: MatcherKind
  @tracked value: string
  @tracked action: RedactAction
  constructor(id = '', kind: MatcherKind = 'keys', value = '', action: RedactAction = 'drop') {
    this.id = id
    this.kind = kind
    this.value = value
    this.action = action
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** The lines of a text field, with no empty line. */
const linesOf = (text: string) =>
  text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)

const list = (text: string) =>
  text
    .split(/[\s,]+/)
    .map(s => s.trim())
    .filter(Boolean)

export function rowsFromRules(rules: ObserveRules): RuleRow[] {
  return (rules.redact ?? []).map(r =>
    r.keys
      ? new RuleRow(r.id, 'keys', r.keys.join(', '), r.action)
      : r.detect
        ? new RuleRow(r.id, 'detect', r.detect.join(', '), r.action)
        : new RuleRow(r.id, 'pattern', r.pattern ?? '', r.action),
  )
}

export function ruleFromRow(row: RuleRow): RedactRule {
  const base = { id: row.id.trim(), action: row.action }
  if (row.kind === 'pattern') return { ...base, pattern: row.value }
  if (row.kind === 'detect') return { ...base, detect: list(row.value) as Detector[] }
  return { ...base, keys: list(row.value) }
}

/**
 * Applies one rule to a sample with the `redact` of core, so the result is the same as in the
 * SDKs. A key rule matches a key, so a sample that is a JSON object goes in as it is; other text
 * goes in as the value of one key. It is `null` when the rule drops the value.
 */
export async function redactSample(
  row: RuleRow,
  sample: string,
  salt?: string,
): Promise<string | null> {
  let json: unknown = null
  try {
    json = JSON.parse(sample)
  } catch {
    // Not JSON: test the text.
  }
  const rules = { redact: [ruleFromRow(row)], ...(salt ? { salt } : {}) }
  if (isObject(json)) return JSON.stringify(await redact(json, rules))
  const out = await redact({ sample }, rules)
  return typeof out.sample === 'string' ? out.sample : null
}

/** The problems of the rows, in words that say what to do. */
export function rowProblems(rows: RuleRow[]): string[] {
  const found = new Set<string>()
  const ids = rows.map(r => r.id.trim())
  if (ids.some(id => !id)) found.add('Give each rule an id.')
  if (new Set(ids).size !== ids.length) found.add('Give each rule its own id.')
  for (const row of rows)
    for (const problem of matcherProblems(row))
      found.add(`Rule ${row.id.trim() || 'with no id'}: ${problem}`)
  return [...found]
}

/** The problems of the matcher of one row: its pattern, its keys or its detectors. */
function matcherProblems(row: RuleRow): string[] {
  if (row.kind === 'pattern') return row.value ? checkPattern(row.value) : ['type a pattern.']
  const values = list(row.value)
  if (values.length === 0) return [`type one ${row.kind === 'keys' ? 'key' : 'detector'} or more.`]
  const unknown = values.some(d => !(DETECTOR_NAMES as string[]).includes(d))
  return row.kind === 'detect' && unknown
    ? [`use only the detectors ${DETECTOR_NAMES.join(', ')}.`]
    : []
}

const isDefaultCapture = (capture: NonNullable<ObserveRules['capture']>) =>
  capture.console!.join() === captureRules(undefined).console.join() &&
  capture.networkAllow!.length === 0 &&
  capture.headers!.length === 0 &&
  !capture.bodies

/** The privacy settings form: the redaction rules, the salt and the replay unmask list. */
export class PrivacySettings {
  @tracked rules: RuleRow[]
  @tracked salt: string
  /** One selector on each line. */
  @tracked unmask: string
  /** The capture rules (OBSERVE.md section 5.3): the console levels to record. */
  @tracked consoleLevels: string[]
  /** The URL patterns that get headers and bodies, one row each. */
  @tracked networkAllow: string[]
  /** The header names to record for an allowed URL, one row each. */
  @tracked headers: string[]
  @tracked bodies: boolean
  @tracked reason = ''
  /** The parts of the rules that the page does not edit (the consent settings). */
  private readonly rest: ObserveRules
  /** The rules had capture rules: save them even when they are the defaults. */
  private readonly hadCapture: boolean
  constructor(rules: ObserveRules = {}) {
    this.rules = rowsFromRules(rules)
    this.salt = rules.salt ?? ''
    this.unmask = (rules.unmask ?? []).join('\n')
    const capture = captureRules(rules.capture)
    this.consoleLevels = capture.console
    this.networkAllow = rules.capture?.networkAllow ?? []
    this.headers = rules.capture?.headers ?? []
    this.bodies = capture.bodies
    this.hadCapture = rules.capture !== undefined
    const { salt: _s, redact: _r, unmask: _u, capture: _c, ...rest } = rules
    this.rest = rest
  }

  /** The capture rules of the form, with the empty rows taken out. */
  capture(): NonNullable<ObserveRules['capture']> {
    const order = ['debug', 'log', 'info', 'warn', 'error']
    return {
      console: order.filter(l => this.consoleLevels.includes(l)) as ConsoleLevel[],
      networkAllow: this.networkAllow.map(s => s.trim()).filter(Boolean),
      headers: this.headers.map(s => s.trim()).filter(Boolean),
      bodies: this.bodies,
    }
  }

  /** The rules for `PUT /observe/rules`. With no salt, the server makes one for a hash rule. */
  toRules(): ObserveRules {
    const unmask = linesOf(this.unmask)
    const capture = this.capture()
    return {
      ...this.rest,
      ...(this.salt.trim() ? { salt: this.salt.trim() } : {}),
      ...(this.rules.length ? { redact: this.rules.map(ruleFromRow) } : {}),
      ...(unmask.length ? { unmask } : {}),
      ...(this.hadCapture || !isDefaultCapture(capture) ? { capture } : {}),
    }
  }
}

export const validatePrivacy = (m: PrivacySettings): Record<string, string[]> => {
  // The capture rules (OBSERVE.md section 5.3): the same check as the server.
  const capture = m.capture()
  return withProblems({
    rules: rowProblems(m.rules),
    salt: saltProblems(m.salt.trim()),
    unmask: linesOf(m.unmask)
      .filter(line => !isUnmaskSelector(line))
      .map(
        line =>
          `Replay cannot use "${line}". Use one compound selector: a tag, #id, .class, [attr] or [attr="value"].`,
      ),
    networkAllow: captureErrors({ networkAllow: capture.networkAllow ?? [] }),
    headers: captureErrors({ headers: capture.headers ?? [] }),
    reason: m.reason.trim() ? [] : ['Say why you change the rules. It goes in the audit log.'],
  })
}

const saltProblems = (salt: string): string[] =>
  salt && new TextEncoder().encode(salt).length < 32
    ? ['Use 32 characters or more, or leave it empty and the server makes one.']
    : []

/** Only the fields with a problem, in their order. */
const withProblems = (fields: Record<string, string[]>): Record<string, string[]> =>
  Object.fromEntries(Object.entries(fields).filter(([, found]) => found.length > 0))

/** The form that uploads an events file. */
export class EventsUpload {
  @tracked file: string
  @tracked reason = ''
  constructor(events: EventsFile | null) {
    this.file = events ? JSON.stringify(events, null, 2) : ''
  }

  parsed(): EventsFile | null {
    try {
      const value = JSON.parse(this.file) as unknown
      return isObject(value) && isObject(value.events) ? (value as unknown as EventsFile) : null
    } catch {
      return null
    }
  }
}

export const validateEventsUpload = (m: EventsUpload): Record<string, string[]> => {
  const errors: Record<string, string[]> = {}
  if (!m.parsed()) {
    errors.file = ['Paste the JSON of benchdog.events.json: an object with an "events" object.']
  }
  if (!m.reason.trim()) errors.reason = ['Say why you change the events. It goes in the audit log.']
  return errors
}

/** The consent settings form (OBSERVE.md section 3.3). */
export class ConsentSettings {
  @tracked mode: 'opt-in' | 'opt-out' | null
  @tracked version: string
  @tracked policyUrl: string
  @tracked reason = ''
  constructor(rules: ObserveRules = {}) {
    this.mode = rules.consent?.mode ?? 'opt-in'
    this.version = rules.consent?.version ?? ''
    this.policyUrl = rules.consent?.policyUrl ?? ''
  }

  /** The rules with these consent settings. The other rules stay as they are. */
  apply(rules: ObserveRules): ObserveRules {
    const policyUrl = this.policyUrl.trim()
    return {
      ...rules,
      consent: {
        mode: this.mode ?? 'opt-in',
        version: this.version.trim(),
        ...(policyUrl ? { policyUrl } : {}),
      },
    }
  }
}

export const validateConsentSettings = (m: ConsentSettings): Record<string, string[]> => {
  const errors: Record<string, string[]> = {}
  if (!m.version.trim())
    errors.version = ['Type a version, for example 2026-12. A new version asks each user again.']
  const url = m.policyUrl.trim()
  if (url && !/^https?:\/\/\S+$/.test(url))
    errors.policyUrl = ['Type a full URL, for example https://shop.example/privacy.']
  if (!m.reason.trim())
    errors.reason = ['Say why you change the consent settings. It goes in the audit log.']
  return errors
}

/** The form of a GDPR or CCPA request for one person. */
export class SubjectRequest {
  @tracked subject = ''
  @tracked reason = ''
  /** The person id, typed again before a deletion (WI-14 of the console workspace PRD). */
  @tracked confirm = ''
}

export const validateSubjectExport = (m: SubjectRequest): Record<string, string[]> =>
  m.subject.trim() ? {} : { subject: ['Type an actor id or an anonymous id, for example user:42.'] }

export const validateSubjectDelete = (m: SubjectRequest): Record<string, string[]> => ({
  ...validateSubjectExport(m),
  ...(m.reason.trim()
    ? {}
    : { reason: ['Say why you delete this data, for example the request number.'] }),
  ...(m.subject.trim() && m.confirm.trim() !== m.subject.trim()
    ? { confirm: [`Type ${m.subject.trim()} to confirm.`] }
    : {}),
})

/** One metric of the metric builder. The first row is the primary metric. */
export class MetricRow {
  @tracked id: string
  @tracked event: string
  @tracked aggregate: Metric['aggregate']
  @tracked property: string
  @tracked windowDays: string
  @tracked direction: Metric['direction']
  constructor(m: Partial<Metric> = {}) {
    this.id = m.id ?? ''
    this.event = m.event ?? ''
    this.aggregate = m.aggregate ?? 'conversion'
    this.property = m.property ?? ''
    this.windowDays = String(m.windowDays ?? 7)
    this.direction = m.direction ?? 'increase'
  }

  toMetric(): Metric {
    return {
      id: this.id.trim(),
      event: this.event.trim(),
      aggregate: this.aggregate,
      ...(this.aggregate === 'sum' ? { property: this.property.trim() } : {}),
      windowDays: Number(this.windowDays),
      direction: this.direction,
    }
  }
}

/** The problems of the metric rows, in words that say what to do. */
export function metricProblems(rows: MetricRow[]): string[] {
  const found = new Set<string>()
  if (rows.length === 0) found.add('Add a primary metric.')
  const ids = rows.map(r => r.id.trim())
  if (ids.some(id => !id)) found.add('Give each metric an id.')
  if (new Set(ids).size !== ids.length) found.add('Give each metric its own id.')
  for (const row of rows)
    for (const problem of metricRowProblems(row))
      found.add(`Metric ${row.id.trim() || 'with no id'}: ${problem}`)
  return [...found]
}

/** `true` for a whole number from 1 to `max`. */
const isWindow = (text: string, max: number) => {
  const n = Number(text)
  return Number.isInteger(n) && n >= 1 && n <= max
}

const metricRowProblems = (row: MetricRow): string[] => [
  ...(row.event.trim() ? [] : ['type the event name.']),
  ...(row.aggregate === 'sum' && !row.property.trim() ? ['type the property to sum.'] : []),
  ...(isWindow(row.windowDays, 90) ? [] : ['use a window of 1 to 90 days.']),
]

/** The experiment form. */
export class ExperimentDraft {
  @tracked key = ''
  @tracked flag = ''
  @tracked control = ''
  /** The treatment variations, separated by commas. */
  @tracked treatments = ''
  @tracked minimumEffect = ''
  @tracked metrics: MetricRow[] = [new MetricRow()]
  @tracked start = true
  @tracked reason = ''

  toExperiment(now = new Date()): Experiment {
    const [primary, ...guardrails] = this.metrics.map(m => m.toMetric())
    return {
      key: this.key.trim(),
      flag: this.flag.trim(),
      control: this.control.trim(),
      treatments: list(this.treatments),
      primary: primary!,
      guardrails,
      minimumEffect: Number(this.minimumEffect),
      status: this.start ? 'running' : 'draft',
      ...(this.start ? { startedAt: now.toISOString() } : {}),
    }
  }
}

export const validateExperiment = (m: ExperimentDraft): Record<string, string[]> => {
  const errors: Record<string, string[]> = {}
  if (!/^[a-z0-9][a-z0-9_.-]*$/.test(m.key))
    errors.key = ['Use lowercase letters, digits and . _ - (for example blue-button).']
  if (!m.flag.trim()) errors.flag = ['Type the key of a variant flag.']
  if (!m.control.trim()) errors.control = ['Type the control variation.']
  if (list(m.treatments).length === 0) errors.treatments = ['Type one treatment variation or more.']
  if (!(Number(m.minimumEffect) > 0))
    errors.minimumEffect = ['Type the smallest effect that matters, above 0.']
  const rows = metricProblems(m.metrics)
  if (rows.length) errors.metrics = rows
  if (!m.reason.trim())
    errors.reason = ['Say why you run this experiment. It goes in the audit log.']
  return errors
}

/** The state form of an issue. */
export class IssueStatusDraft {
  /** `null` when the user clears the select. */
  @tracked state: IssueState | null
  /** For `resolved`: the release with the fix. */
  @tracked release = ''
  @tracked reason = ''
  constructor(state: IssueState = 'resolved') {
    this.state = state
  }
}

export const validateIssueStatus = (m: IssueStatusDraft): Record<string, string[]> => {
  const errors: Record<string, string[]> = {}
  if (!m.state) errors.state = ['Choose a state.']
  if (m.release.trim() && m.state !== 'resolved')
    errors.release = ['Clear the release. Only a resolved issue has a release with the fix.']
  if (!m.reason.trim()) errors.reason = ['Say why the state changes. It goes in the audit log.']
  return errors
}

/** The upload form of one source map. */
export class SourceMapDraft {
  @tracked release = ''
  @tracked file = ''
  @tracked map = ''
  @tracked reason = ''
}

/** `true` for the text of a version 3 source map. */
function isSourceMap(text: string): boolean {
  try {
    const doc = JSON.parse(text) as { version?: unknown; mappings?: unknown } | null
    return doc?.version === 3 && typeof doc.mappings === 'string'
  } catch {
    return false
  }
}

export const validateSourceMap = (m: SourceMapDraft): Record<string, string[]> => {
  const errors: Record<string, string[]> = {}
  if (!m.release.trim())
    errors.release = ['Type the release, as the RUM sends it (for example 1.4.2).']
  if (!m.file.trim() || /^[a-z][a-z0-9+.-]*:|^\/|[?#]/i.test(m.file.trim()))
    errors.file = [
      'Type the path of the minified file, with no host and no leading / (for example assets/app-3f9a2c1d.js).',
    ]
  if (!isSourceMap(m.map)) errors.map = ['Paste the .js.map file: a version 3 source map.']
  if (!m.reason.trim()) errors.reason = ['Say why you upload this map. It goes in the audit log.']
  return errors
}

/** The form that sets the code links of a service in a release (FR-11). */
export class ReleaseCodeDraft {
  @tracked release = ''
  @tracked service = ''
  @tracked repositoryUrl = ''
  @tracked commit = ''
  /** One path map on each line, as `from=to` (the `--path-map` of `benchdog releases set`). */
  @tracked pathMaps = ''
  @tracked reason = ''
}

/** The path maps of the text: one `from=to` on each line. `null` when a line is not a map. */
export function pathMapLines(text: string): { from: string; to: string }[] | null {
  const maps = linesOf(text).map(line => {
    const at = line.indexOf('=')
    return at > 0 ? { from: line.slice(0, at), to: line.slice(at + 1) } : null
  })
  return maps.every(Boolean) && maps.length <= 20 ? (maps as { from: string; to: string }[]) : null
}

export const validateReleaseCode = (m: ReleaseCodeDraft): Record<string, string[]> => {
  const errors: Record<string, string[]> = {}
  if (!m.release.trim())
    errors.release = ['Type the release, as the SDK sends it (for example 1.2).']
  if (!m.service.trim())
    errors.service = [
      'Type the service, as the SDK sends it in service.name (for example shop-api).',
    ]
  if (!/^(?:$|https:\/\/[^/\s]+)/.test(m.repositoryUrl.trim()))
    errors.repositoryUrl = [
      'Type the https URL of the repository (for example https://github.com/alder/shop).',
    ]
  if (!/^(?:|[0-9a-fA-F]{7,40})$/.test(m.commit.trim()))
    errors.commit = ['Type the commit: 7 to 40 hex digits.']
  if (pathMapLines(m.pathMaps) === null)
    errors.pathMaps = ['Type one map on each line, as from=to (for example /app/=api/).']
  if (!m.reason.trim())
    errors.reason = ['Say why you set the code links. It goes in the audit log.']
  return errors
}

/** The trace search form. A search is not a write, so it has no reason. */
/** The query of the traces list (FR-10), from its one search field. */
export interface TraceListQuery {
  service?: string
  errors?: boolean
  release?: string
  name?: string
  minDurationMs?: number
  maxDurationMs?: number
}

const DURATION_HINT = 'Type a duration such as duration:>500ms or duration:1s..2.5s.'
const FIELD = /^(service|status|duration|release|name):(.*)$/

/** A duration in ms from `500ms`, `1s` or `2.5s` (a bare number is ms), or `undefined`. */
function readDuration(text: string): number | undefined {
  const m = /^(\d+(?:\.\d+)?)(ms|s)?$/.exec(text.trim())
  if (!m) return undefined
  return Number(m[1]) * (m[2] === 's' ? 1000 : 1)
}

/** A duration for the search field: `380ms`, `1s`, `2.45s`. */
export function durationToken(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${Number((ms / 1000).toFixed(2))}s`
}

const setBounds = (min?: number, max?: number): DurationRange => ({
  ...(min === undefined ? {} : { minDurationMs: min }),
  ...(max === undefined ? {} : { maxDurationMs: max }),
})

type DurationRange = Pick<TraceListQuery, 'minDurationMs' | 'maxDurationMs'>

/** The bounds of `>500ms`, `<2s` or `1s..2.5s`, or `null` when the text is not one of them. */
function durationRange(value: string): DurationRange | null {
  const range = /^(.+)\.\.(.+)$/.exec(value)
  if (range) {
    const min = readDuration(range[1]!)
    const max = readDuration(range[2]!)
    return min === undefined || max === undefined ? null : setBounds(min, max)
  }
  const bound = /^([<>])=?(.+)$/.exec(value)
  const ms = bound ? readDuration(bound[2]!) : undefined
  if (ms === undefined) return null
  return bound![1] === '>' ? setBounds(ms) : setBounds(undefined, ms)
}

/**
 * Reads the search field of the traces list: `service:`, `status:error`, `release:`, `name:`,
 * `duration:>500ms`, `duration:<2s` and `duration:1s..2.5s`. The rest is text in a span name.
 */
export function parseTraceSearch(q: string): { query: TraceListQuery; errors: string[] } {
  const query: TraceListQuery = {}
  const errors: string[] = []
  const text: string[] = []
  for (const token of q.trim().split(/\s+/).filter(Boolean)) {
    const m = FIELD.exec(token)
    if (!m) {
      text.push(token)
      continue
    }
    const [, key, value = ''] = m
    if (key === 'status') {
      if (value === 'error') query.errors = true
      else errors.push('The status can only be status:error.')
    } else if (key === 'duration') {
      const range = durationRange(value)
      if (range) Object.assign(query, range)
      else errors.push(DURATION_HINT)
    } else if (value) {
      if (key === 'name') text.unshift(value)
      else query[key as 'service' | 'release'] = value
    }
  }
  if (text.length) query.name = text.join(' ')
  return { query, errors }
}

/** Sets one field of the search text (or removes it with `null`), and keeps the rest. */
export function withTraceField(q: string, key: string, value: string | null): string {
  const rest = q
    .trim()
    .split(/\s+/)
    .filter(t => t && !t.startsWith(`${key}:`))
  return [...rest, ...(value === null ? [] : [`${key}:${value}`])].join(' ')
}

/** The search form of the traces list: one field. A search is not a write: no reason. */
export class TraceSearch {
  @tracked q: string
  constructor(q = '') {
    this.q = q
  }
}

export const validateTraceSearch = (m: TraceSearch): Record<string, string[]> => {
  const { errors } = parseTraceSearch(m.q)
  return errors.length ? { q: errors } : {}
}

/** The log search form. */
export class LogSearch {
  @tracked q: string
  constructor(q = '') {
    this.q = q
  }
}

export const validateLogSearch = (m: LogSearch): Record<string, string[]> =>
  m.q.length > 200 ? { q: ['Use 200 characters or fewer.'] } : {}

/** The kind of a condition row. */
export type ConditionKind = AlertCondition['kind']
export type VitalName = 'LCP' | 'CLS' | 'INP'

/** One condition of an alert rule, as a row of the form holds it. Numbers are text. */
export class ConditionRow {
  @tracked kind: ConditionKind
  @tracked threshold: string
  @tracked span: string
  @tracked vital: VitalName
  constructor(
    kind: ConditionKind = 'issue.new',
    threshold = '',
    span = '',
    vital: VitalName = 'LCP',
  ) {
    this.kind = kind
    this.threshold = threshold
    this.span = span
    this.vital = vital
  }

  toCondition(): AlertCondition {
    const n = Number(this.threshold)
    if (this.kind === 'errors') return { kind: 'errors', threshold: n }
    if (this.kind === 'latency')
      return {
        kind: 'latency',
        thresholdMs: n,
        ...(this.span.trim() ? { span: this.span.trim() } : {}),
      }
    if (this.kind === 'vital') return { kind: 'vital', name: this.vital, threshold: n }
    return { kind: this.kind }
  }
}

/** The problems of the condition rows, in words that say what to do. */
export function conditionProblems(rows: ConditionRow[]): string[] {
  if (rows.length === 0) return ['Add a condition.']
  const found = new Set<string>()
  rows.forEach((row, i) => {
    const needs = row.kind === 'errors' || row.kind === 'latency' || row.kind === 'vital'
    if (needs && !(row.threshold.trim() !== '' && Number(row.threshold) >= 0))
      found.add(`Condition ${i + 1}: type a threshold of 0 or more.`)
  })
  return [...found]
}

/** The alert rule form. */
export class AlertRuleDraft {
  @tracked id = ''
  @tracked name = ''
  @tracked conditions: ConditionRow[] = [new ConditionRow()]
  @tracked windowMinutes = '15'
  /** The channel ids, separated by commas. */
  @tracked channels = ''
  @tracked enabled = true
  @tracked reason = ''

  toRule(): AlertRule {
    return {
      id: this.id.trim(),
      name: this.name.trim(),
      conditions: this.conditions.map(c => c.toCondition()),
      windowMinutes: Number(this.windowMinutes),
      channels: list(this.channels),
      enabled: this.enabled,
    }
  }
}

export const validateAlertRule = (m: AlertRuleDraft): Record<string, string[]> => {
  const errors: Record<string, string[]> = {}
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(m.id))
    errors.id = ['Use lowercase letters, digits, _ and - (for example checkout-errors).']
  if (!m.name.trim()) errors.name = ['Type a name that the alert shows.']
  const rows = conditionProblems(m.conditions)
  if (rows.length) errors.conditions = rows
  if (!isWindow(m.windowMinutes, 1440))
    errors.windowMinutes = ['Use a window of 1 to 1440 minutes.']
  if (list(m.channels).length === 0) errors.channels = ['Type the id of one channel or more.']
  if (!m.reason.trim()) errors.reason = ['Say why you add this alert. It goes in the audit log.']
  return errors
}

/** The alert channel form. */
export class AlertChannelDraft {
  @tracked id = ''
  @tracked name = ''
  /** `null` when the user clears the select. */
  @tracked kind: AlertChannel['kind'] | null = 'webhook'
  @tracked target = ''
  @tracked reason = ''

  toChannel(): Omit<AlertChannel, 'id' | 'secret'> {
    return { name: this.name.trim(), kind: this.kind ?? 'webhook', target: this.target.trim() }
  }
}

const isUrl = (text: string) => {
  try {
    return ['http:', 'https:'].includes(new URL(text).protocol)
  } catch {
    return false
  }
}

/** The problems of the channel fields that a test send also needs. */
export const validateChannelTarget = (m: AlertChannelDraft): Record<string, string[]> => {
  const errors: Record<string, string[]> = {}
  if (!m.name.trim()) errors.name = ['Type a name for the channel.']
  if (!m.kind) errors.kind = ['Choose a kind.']
  const target = m.target.trim()
  if (m.kind === 'email' ? !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target) : !isUrl(target))
    errors.target = [
      m.kind === 'email' ? 'Type an email address.' : 'Type the URL of the webhook (https://...).',
    ]
  return errors
}

export const validateAlertChannel = (m: AlertChannelDraft): Record<string, string[]> => {
  const errors = validateChannelTarget(m)
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(m.id))
    errors.id = ['Use lowercase letters, digits, _ and - (for example ops).']
  if (!m.reason.trim()) errors.reason = ['Say why you add this channel. It goes in the audit log.']
  return errors
}
