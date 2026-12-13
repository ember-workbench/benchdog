import type { EventsFile } from './observe.js'
import type { ObserveRules } from './redact.js'
import type { AuditInput } from './store.js'
import type { AuditSource } from './audit.js'
import type { Json } from './types.js'
import type { Experiment, IssueGroup } from './observe-store.js'
import type { PathMap } from './code-links.js'

/** A condition of an alert rule. A rule sends an alert when one of its conditions holds. */
export type AlertCondition =
  /** An issue with its first error in the window. */
  | { kind: 'issue.new' }
  /** A resolved issue that regressed. */
  | { kind: 'issue.regressed' }
  /** More error records in the window than `threshold`. */
  | { kind: 'errors'; threshold: number }
  /** The p95 span duration in the window is above `thresholdMs` (only `span`, when given). */
  | { kind: 'latency'; span?: string; thresholdMs: number }
  /** The p75 of a web vital in the window is above `threshold` (ms, or the CLS score). */
  | { kind: 'vital'; name: 'LCP' | 'CLS' | 'INP'; threshold: number }
  /** A guardrail of an experiment is harmful (the experiment check stopped it). */
  | { kind: 'guardrail' }

/** An alert rule. */
export interface AlertRule {
  id: string
  name: string
  conditions: AlertCondition[]
  /** The window of the metrics and of `issue.new`, in minutes. */
  windowMinutes: number
  /** The ids of the channels that get the alert. */
  channels: string[]
  enabled: boolean
}

/** Where an alert goes. */
export interface AlertChannel {
  id: string
  name: string
  kind: 'slack' | 'email' | 'webhook'
  /** The Slack incoming webhook URL, the email address, or the webhook URL. */
  target: string
  /** The HMAC-SHA256 key of a webhook (`x-benchdog-signature`). The server makes it. */
  secret?: string
}

/** The alert rules, the channels, and what fires now. */
export interface AlertsConfig {
  rules: AlertRule[]
  channels: AlertChannel[]
  /**
   * The signals that fire now, for each rule id (`issue.new:<fingerprint>`, `errors`, ...). The
   * check sends an alert for each signal that is not in this list yet.
   */
  active: Record<string, string[]>
}

/** The state that a user gives an issue. */
export type IssueState = 'open' | 'resolved' | 'ignored'

/** The state of an issue that a user set, with the time of the change. */
export interface IssueStatus {
  fingerprint: string
  state: IssueState
  at: string
  /** For `resolved`: the release with the fix. Older releases do not make the issue regress. */
  release?: string
}

/**
 * The code metadata of one service in one release (OBSERVE.md section 11.5): the repository, the
 * commit and the path maps. An editor sets it with `benchdog releases set` or on the Releases
 * page. It wins over the `vcs.*` resource attributes of the spans.
 */
export interface ReleaseCodeRecord {
  release: string
  service: string
  /** The https URL of the repository. */
  repositoryUrl?: string
  /** 7 to 40 hex digits, in lowercase. */
  commit?: string
  pathMaps: PathMap[]
  updatedAt: string
}

/** The Observe settings of one environment that the dashboard manages. */
export interface ObserveConfig {
  /** The Observe rules for the SDKs and the Collector (OBSERVE.md section 7). */
  rules: ObserveRules
  /** The events file (`benchdog.events.json`), or `null` when none is uploaded. */
  events: EventsFile | null
  /** The experiments, by key. */
  experiments: Experiment[]
  /**
   * The issues that a user changed, by fingerprint. An issue with no status is open.
   * shortcut: one config row holds all of them. Upgrade to a table when an environment has
   * thousands of changed issues.
   */
  issues: IssueStatus[]
  /** The alert rules and channels. */
  alerts: AlertsConfig
  /**
   * The code metadata of each release and service.
   * shortcut: one config row holds all of them. Upgrade to a table (`bd_releases`) when an
   * environment keeps more than some hundred releases.
   */
  releases: ReleaseCodeRecord[]
}

/** One change to the Observe config. */
export type ObserveConfigChange =
  | { kind: 'rules'; rules: ObserveRules }
  | { kind: 'events'; events: EventsFile }
  /** Adds an experiment, or replaces the one with the same key. */
  | { kind: 'experiment'; experiment: Experiment }
  /** Sets the status of an issue, or replaces the one with the same fingerprint. */
  | { kind: 'issue'; issue: IssueStatus }
  /** Not a change of the config: the audit entry of a source map upload. */
  | { kind: 'sourceMap'; release: string; file: string }
  /** Adds an alert rule, or replaces the one with the same id. */
  | { kind: 'alertRule'; rule: AlertRule }
  /** Sets the code metadata of a service in a release, or replaces it. */
  | { kind: 'release'; release: ReleaseCodeRecord }
  /** Adds an alert channel, or replaces the one with the same id. */
  | { kind: 'alertChannel'; channel: AlertChannel }
  /** The signals of a rule that fire now, after a check. `fired` are the new ones. */
  | { kind: 'alertState'; rule: string; active: string[]; fired: string[] }
  /** Not a change of the config: the audit entry of a GDPR or CCPA delete. */
  | { kind: 'subjectDeleted'; subject: string }
  /**
   * Not a change of the config: the audit entry of a GDPR or CCPA export (DEC-8 of the console
   * API data PRD).
   */
  | { kind: 'subjectExported'; subject: string }

/** One audit entry of the Observe config. */
export interface ObserveAuditEntry {
  seq: number
  at: string
  environment: string
  action:
    | 'observe.rules'
    | 'observe.events'
    | 'observe.experiment'
    | 'observe.issue'
    | 'observe.sourcemap'
    | 'observe.release'
    | 'observe.alert.rule'
    | 'observe.alert.channel'
    | 'observe.alert.fired'
    | 'observe.subject.delete'
    | 'observe.subject.export'
  actor: { id: string; name?: string }
  source: AuditSource
  reason?: string
  before: Json
  after: Json
}

/**
 * Where the Observe config is kept, with its own append-only audit log. The flag audit log
 * (SPEC section 8) is frozen at 1.0, so the Observe changes do not go into it.
 */
export interface ObserveConfigStore {
  load(environment: string): Promise<ObserveConfig>
  /** Applies the change and appends its audit entry in one step. */
  write(
    environment: string,
    change: ObserveConfigChange,
    audit: AuditInput,
  ): Promise<ObserveAuditEntry>
  /** The audit entries of an environment, oldest first. */
  auditLog(environment: string): Promise<ObserveAuditEntry[]>
}

const EMPTY: ObserveConfig = {
  rules: {},
  events: null,
  experiments: [],
  issues: [],
  alerts: { rules: [], channels: [], active: {} },
  releases: [],
}

const sameRelease = (a: ReleaseCodeRecord, b: ReleaseCodeRecord) =>
  a.release === b.release && a.service === b.service

/** The audit entry for a change. A store calls this inside its write. */
export function observeAuditEntry(
  environment: string,
  config: ObserveConfig,
  change: ObserveConfigChange,
  audit: AuditInput,
  seq: number,
  now = Date.now(),
): ObserveAuditEntry {
  const before =
    change.kind === 'rules'
      ? config.rules
      : change.kind === 'events'
        ? config.events
        : change.kind === 'experiment'
          ? (config.experiments.find(e => e.key === change.experiment.key) ?? null)
          : change.kind === 'issue'
            ? (config.issues.find(i => i.fingerprint === change.issue.fingerprint) ?? null)
            : change.kind === 'alertRule'
              ? (config.alerts.rules.find(r => r.id === change.rule.id) ?? null)
              : change.kind === 'alertChannel'
                ? publicChannel(config.alerts.channels.find(c => c.id === change.channel.id))
                : change.kind === 'alertState'
                  ? (config.alerts.active[change.rule] ?? [])
                  : change.kind === 'release'
                    ? (config.releases.find(r => sameRelease(r, change.release)) ?? null)
                    : null
  const after =
    change.kind === 'rules'
      ? change.rules
      : change.kind === 'events'
        ? change.events
        : change.kind === 'experiment'
          ? change.experiment
          : change.kind === 'issue'
            ? change.issue
            : change.kind === 'sourceMap'
              ? { release: change.release, file: change.file }
              : change.kind === 'alertRule'
                ? change.rule
                : change.kind === 'alertChannel'
                  ? publicChannel(change.channel)
                  : change.kind === 'alertState'
                    ? { rule: change.rule, active: change.active, fired: change.fired }
                    : change.kind === 'release'
                      ? change.release
                      : { subject: change.subject }
  const actions = {
    rules: 'observe.rules',
    events: 'observe.events',
    experiment: 'observe.experiment',
    issue: 'observe.issue',
    sourceMap: 'observe.sourcemap',
    release: 'observe.release',
    alertRule: 'observe.alert.rule',
    alertChannel: 'observe.alert.channel',
    alertState: 'observe.alert.fired',
    subjectDeleted: 'observe.subject.delete',
    subjectExported: 'observe.subject.export',
  } as const
  return {
    seq,
    at: new Date(now).toISOString(),
    environment,
    action: actions[change.kind],
    actor: { ...audit.actor },
    source: audit.source,
    ...(audit.reason === undefined ? {} : { reason: audit.reason }),
    before: structuredClone(before) as Json,
    after: structuredClone(after) as Json,
  }
}

/** The config after a change. */
export function applyObserveChange(
  config: ObserveConfig,
  change: ObserveConfigChange,
): ObserveConfig {
  if (change.kind === 'rules') return { ...config, rules: change.rules }
  if (change.kind === 'events') return { ...config, events: change.events }
  if (change.kind === 'experiment') {
    const others = config.experiments.filter(e => e.key !== change.experiment.key)
    return { ...config, experiments: [...others, change.experiment] }
  }
  if (change.kind === 'issue') {
    const others = config.issues.filter(i => i.fingerprint !== change.issue.fingerprint)
    return { ...config, issues: [...others, change.issue] }
  }
  if (change.kind === 'release') {
    const others = config.releases.filter(r => !sameRelease(r, change.release))
    return { ...config, releases: [...others, change.release] }
  }
  const { alerts } = config
  if (change.kind === 'alertRule') {
    const others = alerts.rules.filter(r => r.id !== change.rule.id)
    return { ...config, alerts: { ...alerts, rules: [...others, change.rule] } }
  }
  if (change.kind === 'alertChannel') {
    const others = alerts.channels.filter(c => c.id !== change.channel.id)
    return { ...config, alerts: { ...alerts, channels: [...others, change.channel] } }
  }
  if (change.kind === 'alertState') {
    return {
      ...config,
      alerts: { ...alerts, active: { ...alerts.active, [change.rule]: change.active } },
    }
  }
  return config
}

/** The part of a target that a viewer can see: the host of a URL, or the domain of an email. */
export function maskTarget(target: string): string {
  const at = target.lastIndexOf('@')
  if (!target.includes('://') && at > 0) return `****${target.slice(at)}`
  try {
    return `${new URL(target).host}/****`
  } catch {
    return '****'
  }
}

/** A channel with no secret and a masked target, for the audit log and for viewers. */
export function publicChannel(channel: AlertChannel | undefined): AlertChannel | null {
  if (!channel) return null
  const { secret: _, ...rest } = channel
  return { ...rest, target: maskTarget(channel.target) }
}

/**
 * The signals of a check against the signals that fire now: the new ones (to send), and the
 * list to keep. A signal that stops firing leaves the list, so it can fire again later.
 */
export function alertTransition(
  active: readonly string[],
  signals: readonly string[],
): { fired: string[]; active: string[] } {
  const now = [...new Set(signals)].sort()
  return { fired: now.filter(s => !active.includes(s)), active: now }
}

/**
 * The state of an issue: the status that a user set, or `regressed` when a resolved issue has an
 * error after the resolve. With a fix release, only that release or a release first seen after
 * the resolve makes it regress, because the old release can still run for some time.
 */
export function issueState(
  group: IssueGroup,
  status: IssueStatus | undefined,
): IssueState | 'regressed' {
  if (!status || status.state !== 'resolved') return status?.state ?? 'open'
  const at = Date.parse(status.at)
  const after = (iso: string) => Date.parse(iso) > at
  const regressed = status.release
    ? group.releases.some(
        r => after(r.lastSeen) && (r.release === status.release || after(r.firstSeen)),
      )
    : after(group.lastSeen)
  return regressed ? 'regressed' : 'resolved'
}

/** An {@link ObserveConfigStore} in memory, for tests, demos and one-process apps. */
export class MemoryObserveConfigStore implements ObserveConfigStore {
  private readonly configs = new Map<string, ObserveConfig>()
  private readonly logs = new Map<string, ObserveAuditEntry[]>()

  async load(environment: string): Promise<ObserveConfig> {
    return structuredClone(this.configs.get(environment) ?? EMPTY)
  }

  async write(
    environment: string,
    change: ObserveConfigChange,
    audit: AuditInput,
  ): Promise<ObserveAuditEntry> {
    const config = this.configs.get(environment) ?? EMPTY
    const log = this.logs.get(environment) ?? []
    const entry = observeAuditEntry(environment, config, change, audit, log.length + 1)
    this.configs.set(environment, structuredClone(applyObserveChange(config, change)))
    this.logs.set(environment, [...log, entry])
    return structuredClone(entry)
  }

  async auditLog(environment: string): Promise<ObserveAuditEntry[]> {
    return structuredClone(this.logs.get(environment) ?? [])
  }
}

const SYNTAX = '\\.*+?()[]{}|/^$'

/**
 * Checks that a custom redaction pattern is in the portable subset of OBSERVE.md section 4.4.
 * It gives one message for each problem, or `[]`. The dashboard form and the API use it.
 */
export function checkPattern(pattern: string): string[] {
  const errors = new Set<string>()
  let inClass = false
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!
    if (c === '\\') {
      const next = pattern[i + 1] ?? ''
      i += 1
      if (SYNTAX.includes(next) && next !== '') continue
      if (inClass && 'nrt-'.includes(next) && next !== '') continue
      if ('dwsbDWSB'.includes(next) && next !== '') {
        errors.add(`Do not use \\${next}. Use an explicit class such as [0-9].`)
      } else if (next === '-') {
        errors.add('Use \\- only in a class.')
      } else {
        errors.add(`Do not use the escape \\${next}.`)
      }
    } else if (inClass) {
      if (c === ']') inClass = false
    } else if (c === '[') {
      inClass = true
      if (pattern[i + 1] === '^') i += 1
    } else if (c === '.') {
      errors.add('Do not use ".". Use a class such as [^\\n].')
    } else if (c === '^' || c === '$') {
      errors.add('Do not use the anchors ^ and $.')
    } else if (c === '(' && pattern[i + 1] === '?' && pattern[i + 2] !== ':') {
      errors.add('Use only the groups (...) and (?:...).')
    }
  }
  if (errors.size > 0) return [...errors]
  let re: RegExp
  try {
    re = new RegExp(`^(?:${pattern})$`, 'u')
  } catch {
    return ['The pattern is not a valid regular expression.']
  }
  if (re.test('')) return ['The pattern must not match the empty text.']
  return []
}
