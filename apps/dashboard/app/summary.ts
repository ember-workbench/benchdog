import type { Flag, FlagUsage, Serve } from '@benchdog-ts/core'

import { fromExpression } from './expression-model.ts'
import type { Node, Operator } from './expression-model.ts'

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** `true` when the flag serves a share of the actors with its fallthrough. */
const hasRollout = (flag: Flag) =>
  flag.fallthrough !== undefined && flag.fallthrough !== null && 'rollout' in flag.fallthrough

const isSet = (expression: unknown) => expression !== undefined && expression !== null

/** The three choices of the flag page. */
export type ServingMode = 'off' | 'targeted' | 'everyone'

export function servingMode(flag: Flag): ServingMode {
  if (flag.enabled === false) return 'off'
  return flag.gates?.boolean ? 'everyone' : 'targeted'
}

/**
 * What a flag serves now. Each flag has one kind, so the counts of the filters add up:
 *
 * - `off`: nobody. It is killed, or nothing is set.
 * - `everyone`: all actors.
 * - `share`: a part of the actors or of the checks, or a split of variations.
 * - `named`: only the actors, groups, expression or rules that it names.
 */
export interface Serving {
  kind: 'off' | 'everyone' | 'share' | 'named'
  /** The percent of the actors (or checks) that get it: 0 for `off` and `named`. */
  share: number
  /** The words beside the peg in the list: `25% of actors`. */
  text: string
  /** The number of the inspector and the words after it: `25%`, `of all actors get it`. */
  lead: string
  rest: string
}

/** The parts of a flag that name actors: `2 actors`, `staff`, `1 expression`, `2 rules`. */
function namedParts(flag: Flag): string[] {
  const g = flag.gates ?? {}
  return [
    g.actors?.length ? count(g.actors.length, 'actor') : '',
    ...(g.groups ?? []),
    isSet(g.expression) ? '1 expression' : '',
    flag.rules?.length ? count(flag.rules.length, 'rule') : '',
  ].filter(Boolean)
}

const offOf = (flag: Flag) => flag.offVariation ?? 'off'

/** The variation that all the other actors get, when it is not the off variation. */
function restVariation(flag: Flag): string | null {
  const last = flag.fallthrough
  return last && 'variation' in last && last.variation !== offOf(flag) ? last.variation : null
}

const everyone = (flag: Flag) =>
  Boolean(flag.gates?.boolean) ||
  (flag.gates?.percentageOfActors ?? 0) >= 100 ||
  (flag.gates?.percentageOfTime ?? 0) >= 100 ||
  restVariation(flag) !== null

/** The words, with the named parts after a joiner: `50% split, after 2 rules`. */
const withNamed = (text: string, joiner: string, named: string[]) =>
  named.length ? `${text}, ${joiner} ${named.join(', ')}` : text

function shareOf(flag: Flag, named: string[]): Serving | null {
  const g = flag.gates ?? {}
  if (g.percentageOfActors) {
    const share = g.percentageOfActors
    const rest = named.length ? 'of all other actors get it' : 'of all actors get it'
    const text = withNamed(`${share}% of actors`, 'plus', named)
    return { kind: 'share', share, text, lead: `${share}%`, rest }
  }
  const last = flag.fallthrough
  if (last && 'rollout' in last) {
    const parts = last.rollout.filter(r => r.weight > 0)
    const share = parts.filter(r => r.variation !== offOf(flag)).reduce((n, r) => n + r.weight, 0)
    const split = parts.length > 2 ? `${parts.length}-way split` : `${share}% split`
    const text = withNamed(split, 'after', named)
    return {
      kind: 'share',
      share,
      text,
      lead: `${share}%`,
      rest: withNamed('of actors get a new variation', 'after', named),
    }
  }
  const share = g.percentageOfTime
  if (!share) return null
  const text = withNamed(`${share}% of checks`, 'plus', named)
  return { kind: 'share', share, text, lead: `${share}%`, rest: 'of all checks get it' }
}

/** What a flag serves now, in plain words. The list, the inspector and the filters use it. */
export function servingOf(flag: Flag): Serving {
  if (flag.enabled === false)
    return {
      kind: 'off',
      share: 0,
      text: 'Nobody, killed',
      lead: 'Nobody',
      rest: 'gets it: the flag is killed',
    }
  if (everyone(flag))
    return {
      kind: 'everyone',
      share: 100,
      text: 'Everyone',
      lead: '100%',
      rest: 'of all actors get it',
    }
  const named = namedParts(flag)
  const share = shareOf(flag, named)
  if (share) return share
  if (named.length)
    return {
      kind: 'named',
      share: 0,
      text: named.join(', '),
      lead: listed(named),
      rest: 'can get it. No other actor does.',
    }
  return {
    kind: 'off',
    share: 0,
    text: 'Nobody, nothing is set',
    lead: 'Nobody',
    rest: 'gets it: nothing is set',
  }
}

/** `a`, `a and b`, `a, b and c`. */
const listed = (parts: string[]) =>
  parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`

/** Who gets a targeted flag, in a sentence for each state that the API has. */
function targetedWords(flag: Flag): string {
  const named = listed(namedParts(flag))
  const { percentageOfActors, percentageOfTime } = flag.gates ?? {}
  const more = 'plus any actor, group or rule you add'
  if (percentageOfActors) return `${percentageOfActors}% of all actors get it, ${more}.`
  if (hasRollout(flag))
    return `A split gives each actor a variation${named ? `, after ${named}` : ''}.`
  if (percentageOfTime) return `${percentageOfTime}% of all checks get it, ${more}.`
  const rest = restVariation(flag)
  if (rest) return `All actors get "${rest}"${named ? `, after ${named}` : ''}.`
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

/** A filter of the Flags page and a saved view of the sidebar (FR-10, FR-12 of the console workspace PRD). */
export type FlagChip = 'rolling' | 'targeted' | 'on' | 'off' | 'stale'

/** The filters, in the order of the page. Each flag is in one of the first four. */
export const FLAG_CHIPS: { id: FlagChip; label: string; apart?: boolean }[] = [
  { id: 'rolling', label: 'Rolling out' },
  { id: 'targeted', label: 'Targeted' },
  { id: 'on', label: 'On' },
  { id: 'off', label: 'Off' },
  // A stale flag is also in one of the others, so it stands apart.
  { id: 'stale', label: 'Stale', apart: true },
]

const CHIP_OF: Record<Serving['kind'], FlagChip> = {
  share: 'rolling',
  named: 'targeted',
  everyone: 'on',
  off: 'off',
}

/** `true` when the flag is in the filter. Stale: the usage report says so. */
export const inFlagChip = (chip: FlagChip, flag: Flag, usage?: FlagUsage): boolean =>
  chip === 'stale' ? usage?.stale === true : CHIP_OF[servingOf(flag).kind] === chip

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
