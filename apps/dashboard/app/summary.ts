import type { Flag, FlagUsage, Gates, Serve } from '@benchdog-ts/core'

import { fromExpression } from './expression-model.ts'
import type { Node, Operator } from './expression-model.ts'

/** A short state of a flag for the list: what decides who gets it. */
export function summarize(flag: Flag): { text: string; tone: 'off' | 'on' | 'partial' } {
  if (flag.enabled === false) return { text: 'Killed', tone: 'off' }
  if (flag.gates?.boolean) return { text: 'On for everyone', tone: 'on' }
  const parts = [...gateParts(flag), ...(hasRollout(flag) ? ['rollout'] : [])]
  return parts.length ? { text: parts.join(' · '), tone: 'partial' } : { text: 'Off', tone: 'off' }
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** `true` when the flag serves a share of the actors with its fallthrough. */
const hasRollout = (flag: Flag) =>
  flag.fallthrough !== undefined && flag.fallthrough !== null && 'rollout' in flag.fallthrough

/** One short text for each gate that is set, and for the rules. */
function gateParts(flag: Flag): string[] {
  const g = flag.gates ?? {}
  return [
    g.actors?.length ? count(g.actors.length, 'actor') : '',
    g.groups?.length ? `groups: ${g.groups.join(', ')}` : '',
    isSet(g.expression) ? 'expression' : '',
    flag.rules?.length ? count(flag.rules.length, 'rule') : '',
    ...shareParts(g),
  ].filter(Boolean)
}

const isSet = (expression: unknown) => expression !== undefined && expression !== null

const shareParts = (g: Gates): string[] => [
  g.percentageOfActors ? `${g.percentageOfActors}% of actors` : '',
  g.percentageOfTime ? `${g.percentageOfTime}% of the time` : '',
]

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
  if (chip === 'rolling') return isRollingOut(flag)
  const tone = summarize(flag).tone
  return chip === 'on' ? tone === 'on' || isAtAll(flag) : tone === 'off'
}

const isPartial = (n = 0) => n > 0 && n < 100

function isRollingOut(flag: Flag): boolean {
  const g = flag.gates ?? {}
  if (flag.enabled === false || g.boolean) return false
  return isPartial(g.percentageOfActors) || isPartial(g.percentageOfTime) || hasRollout(flag)
}

/** `true` for an enabled flag at 100% of the actors. */
const isAtAll = (flag: Flag) =>
  flag.enabled !== false && (flag.gates?.percentageOfActors ?? 0) >= 100

/** The three choices of the flag page. */
export type ServingMode = 'off' | 'targeted' | 'everyone'

export function servingMode(flag: Flag): ServingMode {
  if (flag.enabled === false) return 'off'
  return flag.gates?.boolean ? 'everyone' : 'targeted'
}

/** `a`, `a and b`, `a, b and c`. */
const listed = (parts: string[]) =>
  parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`

/** What a flag names: `2 actors`, `staff`, `1 expression`, `2 rules`. */
function namedParts(flag: Flag): string[] {
  const g = flag.gates ?? {}
  return [
    g.actors?.length ? count(g.actors.length, 'actor') : '',
    ...(g.groups ?? []),
    isSet(g.expression) ? '1 expression' : '',
    flag.rules?.length ? count(flag.rules.length, 'rule') : '',
  ].filter(Boolean)
}

/** Who gets a targeted flag, in a sentence for each state that the API has. */
function targetedWords(flag: Flag): string {
  const g = flag.gates ?? {}
  const named = listed(namedParts(flag))
  if (g.percentageOfActors)
    return `${g.percentageOfActors}% of all actors get it, plus any actor, group or rule you add.`
  if (hasRollout(flag))
    return `A split gives each actor a variation${named ? `, after ${named}` : ''}.`
  if (g.percentageOfTime)
    return `${g.percentageOfTime}% of all checks get it, plus any actor, group or rule you add.`
  if (named) return `Only ${named} can get it.`
  return 'Nobody gets it yet. Add an actor, a group, a rule or a share.'
}

/** Who gets a flag with its serving mode, in one or two sentences. */
export function servingWords(flag: Flag): string {
  const mode = servingMode(flag)
  if (mode === 'targeted') return targetedWords(flag)
  if (mode === 'everyone') return 'All actors get it. The audience below does not apply.'
  return 'Nobody gets it. The audience below stays for the next time that the flag is on.'
}

/** One line of "Who gets it now": a short lead (a count or a share) and what it counts. */
export interface WhoLine {
  lead: string
  text: string
  /** The line adds detail. It is not a count of actors. */
  muted?: boolean
}

/** Who gets a flag, in plain words, one line for each gate that is set. */
export function whoGetsIt(flag: Flag): WhoLine[] {
  if (flag.enabled === false)
    return [{ lead: 'No one', text: 'The flag is not enabled.', muted: true }]
  if (flag.gates?.boolean) return [{ lead: 'All', text: 'actors: the flag is on for everyone' }]
  const lines = [...namedLines(flag), ...shareLines(flag), ...moreLines(flag)]
  return lines.length ? lines : [{ lead: 'No one', text: 'No gate is set.', muted: true }]
}

/** The lines of the actors and the groups that the flag names. */
function namedLines(flag: Flag): WhoLine[] {
  const actors = flag.gates?.actors?.length ?? 0
  const groups = flag.gates?.groups ?? []
  const lines: WhoLine[] = []
  if (actors)
    lines.push({ lead: String(actors), text: actors === 1 ? 'actor by id' : 'actors by id' })
  if (groups.length)
    lines.push({
      lead: String(groups.length),
      text: `${groups.length === 1 ? 'group' : 'groups'}: ${groups.join(', ')}`,
    })
  return lines
}

/** The lines of the percentage gates. */
function shareLines(flag: Flag): WhoLine[] {
  const g = flag.gates ?? {}
  const lines: WhoLine[] = []
  if (g.percentageOfActors)
    lines.push({
      lead: `${g.percentageOfActors}%`,
      text: namedLines(flag).length ? 'of all other actors' : 'of all actors',
    })
  if (g.percentageOfTime) lines.push({ lead: `${g.percentageOfTime}%`, text: 'of all checks' })
  return lines
}

/** One line for the expression gate and the rules. */
function moreLines(flag: Flag): WhoLine[] {
  const more = [
    ...(isSet(flag.gates?.expression) ? ['1 expression gate'] : []),
    ...(flag.rules?.length ? [count(flag.rules.length, 'rule')] : []),
  ]
  return more.length ? [{ lead: '+', text: more.join(', '), muted: true }] : []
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

/** The text between two parts of a group. */
function joiner(all: boolean, next: Node): string {
  if (!all) return ' or '
  // "for 25% of actors" and "from <time>" read well after a comma, with no "and".
  return next.kind === 'percentage' || next.kind === 'time' ? ', ' : ', and '
}

function phrase(node: Node, inAny = false): string {
  if (node.kind !== 'group') return leafPhrase(node)
  if (node.children.length === 0) return 'no condition'
  const all = node.op === 'All'
  const text = node.children.map((c, i) => `${i ? joiner(all, c) : ''}${phrase(c, !all)}`).join('')
  // An `All` in an `Any` gets brackets, so "a or b, and c" has one meaning.
  return all && inAny && node.children.length > 1 ? `(${text})` : text
}

const orDots = (text: string) => text || '…'

function leafPhrase(node: Exclude<Node, { kind: 'group' }>): string {
  switch (node.kind) {
    case 'raw':
      return 'a JSON expression matches'
    case 'condition':
      return `${orDots(node.property)} ${VERBS[node.operator]} ${orDots(node.value)}`
    case 'segment':
      return `the actor is in ${orDots(node.name)}`
    case 'percentage':
      return `for ${orDots(node.percentage)}% of actors${
        node.property === 'flipper_id' ? '' : ` by ${orDots(node.property)}`
      }`
    case 'time':
      return `${TIMES[node.operator]} ${orDots(node.at)}`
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
  let others = 0
  return partsOf(flag, off)
    .filter(p => p.weight > 0)
    .map(p => ({
      ...p,
      tone: p.variation === off ? 'off' : others++ === 0 ? 'on' : 'alt',
    }))
}

function partsOf(flag: Flag, off: string): { variation: string; weight: number }[] {
  const on = flag.onVariation ?? 'on'
  if (flag.enabled === false) return [{ variation: off, weight: 100 }]
  if (flag.gates?.boolean) return [{ variation: on, weight: 100 }]
  if (flag.fallthrough && 'rollout' in flag.fallthrough) return flag.fallthrough.rollout
  const share = flag.gates?.percentageOfActors
  if (!share) return [{ variation: flag.fallthrough?.variation ?? off, weight: 100 }]
  return [
    { variation: on, weight: share },
    { variation: off, weight: 100 - share },
  ]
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
