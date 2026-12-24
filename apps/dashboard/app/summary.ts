import type { Flag, FlagUsage, Serve } from '@benchdog-ts/core'

import { fromExpression } from './expression-model.ts'
import type { Node, Operator } from './expression-model.ts'

/** A short state of a flag for the list: what decides who gets it. */
export function summarize(flag: Flag): { text: string; tone: 'off' | 'on' | 'partial' } {
  if (flag.enabled === false) return { text: 'Killed', tone: 'off' }
  const g = flag.gates ?? {}
  if (g.boolean) return { text: 'On for everyone', tone: 'on' }
  const parts: string[] = []
  if (g.actors?.length) parts.push(`${g.actors.length} actor${g.actors.length === 1 ? '' : 's'}`)
  if (g.groups?.length) parts.push(`groups: ${g.groups.join(', ')}`)
  if (g.expression != null) parts.push('expression')
  if (flag.rules?.length)
    parts.push(`${flag.rules.length} rule${flag.rules.length === 1 ? '' : 's'}`)
  if (g.percentageOfActors) parts.push(`${g.percentageOfActors}% of actors`)
  if (g.percentageOfTime) parts.push(`${g.percentageOfTime}% of the time`)
  if (flag.fallthrough && 'rollout' in flag.fallthrough) parts.push('rollout')
  return parts.length ? { text: parts.join(' · '), tone: 'partial' } : { text: 'Off', tone: 'off' }
}

/** A chip of the Flags page and a saved view of the sidebar (FR-10, FR-12 of the console workspace PRD). */
export type FlagChip = 'rolling' | 'on' | 'off' | 'stale'

/** The chips, with their labels, in the order of the Flags board. */
export const FLAG_CHIPS: { id: FlagChip; label: string }[] = [
  { id: 'rolling', label: 'Rolling out' },
  { id: 'on', label: 'On' },
  { id: 'off', label: 'Off' },
  { id: 'stale', label: 'Stale' },
]

/**
 * `true` when the flag is in the chip. Rolling out: a share of the actors or of the time between 0
 * and 100%, or a rollout fallthrough. On: on for everyone. Off: killed, or no gate. Stale: the
 * usage report says so.
 */
export function inFlagChip(chip: FlagChip, flag: Flag, usage?: FlagUsage): boolean {
  if (chip === 'stale') return usage?.stale === true
  const g = flag.gates ?? {}
  const share = (n: number | undefined) => (n ?? 0) > 0 && (n ?? 0) < 100
  if (chip === 'rolling')
    return (
      flag.enabled !== false &&
      !g.boolean &&
      (share(g.percentageOfActors) ||
        share(g.percentageOfTime) ||
        (flag.fallthrough !== undefined && 'rollout' in flag.fallthrough))
    )
  const tone = summarize(flag).tone
  if (chip === 'on')
    return tone === 'on' || (flag.enabled !== false && (g.percentageOfActors ?? 0) >= 100)
  return tone === 'off'
}

/** One line of "Who gets it now": a short lead (a count or a share) and what it counts. */
export interface WhoLine {
  lead: string
  text: string
  /** The line adds detail. It is not a count of actors. */
  muted?: boolean
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Who gets a flag, in plain words, one line for each gate that is set. */
export function whoGetsIt(flag: Flag): WhoLine[] {
  if (flag.enabled === false)
    return [{ lead: 'No one', text: 'The flag is not enabled.', muted: true }]
  const g = flag.gates ?? {}
  if (g.boolean) return [{ lead: 'All', text: 'actors: the flag is on for everyone' }]
  const lines: WhoLine[] = []
  const actors = g.actors?.length ?? 0
  const groups = g.groups ?? []
  if (actors)
    lines.push({ lead: String(actors), text: actors === 1 ? 'actor by id' : 'actors by id' })
  if (groups.length)
    lines.push({
      lead: String(groups.length),
      text: `${groups.length === 1 ? 'group' : 'groups'}: ${groups.join(', ')}`,
    })
  if (g.percentageOfActors)
    lines.push({
      lead: `${g.percentageOfActors}%`,
      text: actors || groups.length ? 'of all other actors' : 'of all actors',
    })
  if (g.percentageOfTime) lines.push({ lead: `${g.percentageOfTime}%`, text: 'of all checks' })
  const more = [
    ...(g.expression != null ? ['1 expression gate'] : []),
    ...(flag.rules?.length ? [count(flag.rules.length, 'rule')] : []),
  ]
  if (more.length) lines.push({ lead: '+', text: more.join(', '), muted: true })
  return lines.length ? lines : [{ lead: 'No one', text: 'No gate is set.', muted: true }]
}

const VERBS: Record<Operator, string> = {
  Equal: 'is',
  NotEqual: 'is not',
  GreaterThan: 'is more than',
  GreaterThanOrEqualTo: 'is at least',
  LessThan: 'is less than',
  LessThanOrEqualTo: 'is at most',
}
const TIMES: Record<Operator, string> = {
  Equal: 'at',
  NotEqual: 'not at',
  GreaterThan: 'after',
  GreaterThanOrEqualTo: 'from',
  LessThan: 'before',
  LessThanOrEqualTo: 'until',
}

function phrase(node: Node, inAny = false): string {
  switch (node.kind) {
    case 'raw':
      return 'a JSON expression matches'
    case 'group': {
      if (node.children.length === 0) return 'no condition'
      const all = node.op === 'All'
      // "for 25% of actors" and "from <time>" read well after a comma, with no "and".
      const join = (c: Node) =>
        !all ? ' or ' : c.kind === 'percentage' || c.kind === 'time' ? ', ' : ', and '
      const text = node.children.map((c, i) => `${i ? join(c) : ''}${phrase(c, !all)}`).join('')
      // An `All` in an `Any` gets brackets, so "a or b, and c" has one meaning.
      return all && inAny && node.children.length > 1 ? `(${text})` : text
    }
    case 'condition':
      return `${node.property || '…'} ${VERBS[node.operator]} ${node.value || '…'}`
    case 'segment':
      return `the actor is in ${node.name || '…'}`
    case 'percentage':
      return `for ${node.percentage || '…'}% of actors${
        node.property === 'flipper_id' ? '' : ` by ${node.property || '…'}`
      }`
    case 'time':
      return `${TIMES[node.operator]} ${node.at || '…'}`
  }
}

/** An expression as one plain sentence: `plan is pro, and country is CA or US.` */
export function inWords(node: Node): string {
  return `${phrase(node)}.`
}

/** A part of the rollout bar: a variation, its share in percent, and its colour. */
export interface Share {
  variation: string
  weight: number
  /** `off` for the off variation, `on` for the first other variation, `alt` for the next. */
  tone: 'on' | 'off' | 'alt'
}

/**
 * What the flag serves now to the actors that no actor, group, expression gate or rule names
 * (WI-10 of the console workspace PRD): the share of each variation. It reads the flag only.
 */
export function servingNow(flag: Flag): Share[] {
  const off = flag.offVariation ?? 'off'
  const on = flag.onVariation ?? 'on'
  const g = flag.gates ?? {}
  let parts: { variation: string; weight: number }[]
  if (flag.enabled === false) parts = [{ variation: off, weight: 100 }]
  else if (g.boolean) parts = [{ variation: on, weight: 100 }]
  else if (flag.fallthrough && 'rollout' in flag.fallthrough) parts = flag.fallthrough.rollout
  else if (g.percentageOfActors)
    parts = [
      { variation: on, weight: g.percentageOfActors },
      { variation: off, weight: 100 - g.percentageOfActors },
    ]
  else parts = [{ variation: flag.fallthrough?.variation ?? off, weight: 100 }]
  let others = 0
  return parts
    .filter(p => p.weight > 0)
    .map(p => ({
      ...p,
      tone: p.variation === off ? 'off' : others++ === 0 ? 'on' : 'alt',
    }))
}

const served = (serve: Serve) =>
  'rollout' in serve
    ? `rollout ${serve.rollout.map(r => `${r.variation} ${r.weight}%`).join(', ')}`
    : serve.variation
const short = (expression: Parameters<typeof fromExpression>[0]) =>
  inWords(fromExpression(expression)).replace(/\.$/, '')

/**
 * The expression gate, the rules and the fallthrough of a flag as short lines, for the
 * inspector: `if the actor is in staff → on`, then `else rollout on 50%, off 50%`.
 */
export function shortRules(flag: Flag): string[] {
  const lines: string[] = []
  const gate = flag.gates?.expression
  if (gate !== undefined && gate !== null) lines.push(`gate: ${short(gate)}`)
  for (const rule of flag.rules ?? [])
    lines.push(`if ${short(rule.expression)} → ${served(rule.serve)}`)
  if (lines.length && flag.fallthrough) lines.push(`else ${served(flag.fallthrough)}`)
  return lines
}
