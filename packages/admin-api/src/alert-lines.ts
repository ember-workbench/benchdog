import { issueState } from '@benchdog-ts/core'
import type { AlertCondition, AlertRule, ObserveConfig, ObserveStore } from '@benchdog-ts/core'

import type { AlertLine } from './alerts.js'

/** The days that an issue route and an alert read by default. */
export const ISSUE_DAYS = 14

type ConditionOf<K extends AlertCondition['kind']> = Extract<AlertCondition, { kind: K }>

/** What the conditions of one rule share: the store, the config and the window. */
interface AlertScope {
  observe: ObserveStore
  env: string
  config: ObserveConfig
  to: Date
  from: string
  range: { from: string; to: string }
  window: string
}

/** The issues of the last {@link ISSUE_DAYS} days, each with its state. */
const issuesOf = async (scope: AlertScope) => {
  const { observe, env, config, to } = scope
  const groups = await observe.issues(env, {
    from: new Date(+to - ISSUE_DAYS * 86_400_000).toISOString(),
    to: to.toISOString(),
  })
  const statuses = new Map(config.issues.map(i => [i.fingerprint, i]))
  return groups.map(g => ({ group: g, state: issueState(g, statuses.get(g.fingerprint)) }))
}

const newIssueLines = async (scope: AlertScope): Promise<AlertLine[]> => {
  const lines: AlertLine[] = []
  for (const { group: g } of await issuesOf(scope)) {
    if (Date.parse(g.firstSeen) < Date.parse(scope.from)) continue
    lines.push({
      signal: `issue.new:${g.fingerprint}`,
      message: `New issue: ${g.type}: ${g.message}`,
    })
  }
  return lines
}

const regressedLines = async (scope: AlertScope): Promise<AlertLine[]> => {
  const lines: AlertLine[] = []
  for (const { group: g, state } of await issuesOf(scope)) {
    if (state !== 'regressed') continue
    lines.push({
      signal: `issue.regressed:${g.fingerprint}`,
      message: `The issue regressed: ${g.type}: ${g.message}`,
    })
  }
  return lines
}

const errorLines = async (scope: AlertScope, c: ConditionOf<'errors'>): Promise<AlertLine[]> => {
  const n = (await scope.observe.alertMetric(scope.env, scope.range, { kind: 'errors' })) ?? 0
  if (!(n > c.threshold)) return []
  return [
    { signal: 'errors', message: `${n} errors in ${scope.window} (more than ${c.threshold})` },
  ]
}

const latencyLines = async (scope: AlertScope, c: ConditionOf<'latency'>): Promise<AlertLine[]> => {
  const metric = { kind: 'latency' as const, ...(c.span ? { span: c.span } : {}) }
  const p95 = await scope.observe.alertMetric(scope.env, scope.range, metric)
  if (p95 === null || !(p95 > c.thresholdMs)) return []
  return [
    {
      signal: c.span ? `latency:${c.span}` : 'latency',
      message: `p95 ${c.span ? `of ${c.span} ` : ''}is ${p95} ms in ${scope.window} (above ${c.thresholdMs} ms)`,
    },
  ]
}

const vitalLines = async (scope: AlertScope, c: ConditionOf<'vital'>): Promise<AlertLine[]> => {
  const p75 = await scope.observe.alertMetric(scope.env, scope.range, {
    kind: 'vital',
    name: c.name,
  })
  if (p75 === null || !(p75 > c.threshold)) return []
  return [
    {
      signal: `vital:${c.name}`,
      message: `p75 ${c.name} is ${p75} in ${scope.window} (above ${c.threshold})`,
    },
  ]
}

const guardrailLines = (scope: AlertScope): AlertLine[] =>
  scope.config.experiments
    .filter(e => e.status === 'stopped' && e.stoppedReason?.startsWith('The guardrail'))
    .map(e => ({
      signal: `guardrail:${e.key}`,
      message: `The experiment ${e.key} stopped: ${e.stoppedReason}`,
    }))

const conditionLines = async (scope: AlertScope, c: AlertCondition): Promise<AlertLine[]> => {
  switch (c.kind) {
    case 'issue.new':
      return newIssueLines(scope)
    case 'issue.regressed':
      return regressedLines(scope)
    case 'errors':
      return errorLines(scope, c)
    case 'latency':
      return latencyLines(scope, c)
    case 'vital':
      return vitalLines(scope, c)
    default:
      return guardrailLines(scope)
  }
}

/** The signals of a rule at `to`, each with the line of its alert. */
export async function alertLines(
  observe: ObserveStore,
  target: { env: string; config: ObserveConfig; rule: AlertRule },
  to: Date,
): Promise<AlertLine[]> {
  const { env, config, rule } = target
  const from = new Date(+to - rule.windowMinutes * 60_000).toISOString()
  const scope: AlertScope = {
    observe,
    env,
    config,
    to,
    from,
    range: { from, to: to.toISOString() },
    window: `${rule.windowMinutes} min`,
  }
  const lines: AlertLine[] = []
  for (const c of rule.conditions) lines.push(...(await conditionLines(scope, c)))
  return lines
}
