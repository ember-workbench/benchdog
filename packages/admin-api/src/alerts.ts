import { maskTarget, signWebhook } from '@benchdog-ts/core'
import type { AlertChannel, AlertCondition, AlertRule } from '@benchdog-ts/core'

/** An email that an alert sends. The host sends it (`sendEmail` of the admin API). */
export interface AlertEmail {
  to: string
  subject: string
  text: string
}

/** One alert of a rule: a signal and the line that says what happened. */
export interface AlertLine {
  signal: string
  message: string
}

const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const VITALS = ['LCP', 'CLS', 'INP'] as const

const positive = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

const latencyProblem = (c: Extract<AlertCondition, { kind: 'latency' }>): string | null => {
  if (c.span !== undefined && (typeof c.span !== 'string' || !c.span))
    return 'The span name of a latency condition must be text'
  return positive(c.thresholdMs) ? null : 'A latency condition needs thresholdMs of 0 or more'
}

const vitalProblem = (c: Extract<AlertCondition, { kind: 'vital' }>): string | null => {
  if (!VITALS.includes(c.name)) return 'A vital condition needs the vital LCP, CLS or INP'
  return positive(c.threshold) ? null : 'A vital condition needs a threshold of 0 or more'
}

/** Checks one condition. Gives the problem, or `null`. */
function conditionProblem(c: AlertCondition): string | null {
  switch (c.kind) {
    case 'issue.new':
    case 'issue.regressed':
    case 'guardrail':
      return null
    case 'errors':
      return positive(c.threshold) ? null : 'An errors condition needs a threshold of 0 or more'
    case 'latency':
      return latencyProblem(c)
    case 'vital':
      return vitalProblem(c)
    default:
      return 'Each condition needs a kind: issue.new, issue.regressed, errors, latency, vital or guardrail'
  }
}

const idProblem = (id: string) =>
  ID.test(id) ? null : 'The id must be 1 to 64 lowercase letters, digits, _ and -'

const nameProblem = (r: Partial<AlertRule | AlertChannel>) =>
  typeof r.name !== 'string' || !r.name.trim() ? '"name" is required' : null

const conditionsProblem = (r: Partial<AlertRule>): string | null => {
  if (!Array.isArray(r.conditions) || r.conditions.length === 0)
    return 'A rule needs one condition or more'
  for (const c of r.conditions) {
    const problem = conditionProblem((c ?? {}) as AlertCondition)
    if (problem) return problem
  }
  return null
}

const windowProblem = (r: Partial<AlertRule>) =>
  !Number.isInteger(r.windowMinutes) || r.windowMinutes! < 1 || r.windowMinutes! > 1440
    ? '"windowMinutes" must be a whole number from 1 to 1440'
    : null

const ruleChannelsProblem = (r: Partial<AlertRule>, channels: string[]): string | null => {
  if (!Array.isArray(r.channels) || r.channels.length === 0)
    return 'A rule needs one channel or more'
  const unknown = r.channels.find(c => !channels.includes(c))
  return unknown === undefined ? null : `No channel "${String(unknown)}"`
}

/** Checks an alert rule of `PUT /observe/alerts/rules/:id`. Gives the problem, or `null`. */
export function ruleProblem(value: unknown, id: string, channels: string[]): string | null {
  const r = (value ?? {}) as Partial<AlertRule>
  return (
    idProblem(id) ??
    nameProblem(r) ??
    conditionsProblem(r) ??
    windowProblem(r) ??
    ruleChannelsProblem(r, channels) ??
    (typeof r.enabled === 'boolean' ? null : '"enabled" must be true or false')
  )
}

const emailProblem = (c: Partial<AlertChannel>, canEmail: boolean): string | null => {
  if (!canEmail) return 'This backend cannot send email. Give createAdminApi a sendEmail function'
  return typeof c.target === 'string' && EMAIL.test(c.target)
    ? null
    : 'The target of an email channel is an email address'
}

const urlProblem = (c: Partial<AlertChannel>): string | null => {
  try {
    const url = new URL(String(c.target))
    if (url.protocol === 'https:' || url.protocol === 'http:') return null
  } catch {
    // Falls through.
  }
  return `The target of a ${c.kind} channel is an http or https URL`
}

/** Checks a channel. Gives the problem, or `null`. */
export function channelProblem(value: unknown, canEmail: boolean): string | null {
  const c = (value ?? {}) as Partial<AlertChannel>
  const named = nameProblem(c)
  if (named) return named
  if (c.kind === 'email') return emailProblem(c, canEmail)
  if (c.kind !== 'slack' && c.kind !== 'webhook') return '"kind" must be slack, email or webhook'
  return urlProblem(c)
}

/** The text of an alert, for Slack and email. */
export function alertText(rule: { name: string }, environment: string, lines: AlertLine[]): string {
  return [
    `Benchdog alert "${rule.name}" in ${environment}:`,
    ...lines.map(l => `- ${l.message}`),
  ].join('\n')
}

/** Options to send an alert. */
export interface DeliveryOptions {
  fetch: (url: string, init: RequestInit) => Promise<Response>
  sendEmail?: (email: AlertEmail) => Promise<void>
}

/** Sends the alert lines of a rule to one channel. Throws a readable error when it fails. */
export async function deliver(
  channel: AlertChannel,
  alert: { rule: { id: string; name: string }; environment: string; lines: AlertLine[] },
  options: DeliveryOptions,
): Promise<void> {
  const { rule, environment, lines } = alert
  const text = alertText(rule, environment, lines)
  if (channel.kind === 'email') {
    if (!options.sendEmail) throw new Error('This backend cannot send email')
    await options.sendEmail({ to: channel.target, subject: `Benchdog alert: ${rule.name}`, text })
    return
  }
  const body =
    channel.kind === 'slack'
      ? JSON.stringify({ text })
      : JSON.stringify({ rule, environment, alerts: lines, at: new Date().toISOString() })
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (channel.kind === 'webhook' && channel.secret) {
    headers['x-benchdog-signature'] = await signWebhook(body, channel.secret)
  }
  let response: Response
  try {
    response = await options.fetch(channel.target, { method: 'POST', headers, body })
  } catch (e) {
    throw new Error(`${maskTarget(channel.target)} did not answer: ${(e as Error).message}`, {
      cause: e,
    })
  }
  if (!response.ok) throw new Error(`${maskTarget(channel.target)} answered ${response.status}`)
}
