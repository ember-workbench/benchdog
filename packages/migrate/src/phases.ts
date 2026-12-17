import { PHASES, STATUSES } from './types.js'
import type {
  Action,
  Facts,
  ForwardPhase,
  Gate,
  MigrationState,
  Phase,
  TransitionCode,
  TransitionRequest,
  TransitionResult,
  VerifyPolicy,
} from './types.js'

const ALL_PHASES: readonly string[] = [...PHASES, 'rolled_back']
const TERMINAL: readonly string[] = ['closed', 'rolled_back']
/** The gates of each forward edge, by the phase that the edge enters. */
export const GATES: Readonly<Record<Exclude<ForwardPhase, 'planned'>, readonly Gate[]>> = {
  expanded: ['expand_applied'],
  dual_writing: ['writers_ready'],
  backfilling: ['writers_ready', 'old_builds_drained'],
  backfilled: ['jobs_succeeded'],
  verifying: ['backfill_finalized'],
  reads_ramping: [
    'invariants_passed',
    'offline_mismatches',
    'full_diff_passed',
    'shadow_mismatches',
  ],
  cut_over: ['reads_at_100'],
  soaking: ['reverse_verify_running'],
  cleanup_merged: [
    'soak_elapsed',
    'reverse_mismatches',
    'reference_scan_clean',
    'cleanup_deployed',
  ],
  contracted: ['drop_applied'],
  closed: ['flag_archived', 'scaffolding_removed'],
}

/** The forward edges that do not change what the app reads or writes. Automation can take them. */
export const AUTOMATION_OK: readonly Phase[] = ['backfilled', 'soaking', 'contracted', 'closed']

/** The forward edges that need the approval of a second person. */
export const APPROVAL: readonly Phase[] = ['cut_over', 'cleanup_merged']

/** The edges back. A person or automation can take them, in each status. */
export const RETREATS: Readonly<Partial<Record<Phase, readonly Phase[]>>> = {
  reads_ramping: ['verifying'],
  cut_over: ['verifying'],
  soaking: ['verifying'],
  verifying: ['backfilling'],
  backfilled: ['backfilling'],
}

/** The phases that a person can roll back from: the app still reads the old side. */
export const ROLLBACK_FROM: readonly Phase[] = [
  'planned',
  'expanded',
  'dual_writing',
  'backfilling',
  'backfilled',
  'verifying',
]

type GateCheck = (facts: Facts, policy: VerifyPolicy) => boolean

/** True when all of the sides of a count are in: at least one, and each one is done. */
const allDone = (total: number | undefined, done: number | undefined): boolean =>
  total !== undefined && total >= 1 && done === total

function shadowOpen(facts: Facts, policy: VerifyPolicy): boolean {
  if (!policy.shadowReads) return true
  const s = facts.shadow
  if (s == null || s.compared < policy.minSamples) return false
  return s.compared === 0 || s.mismatches / s.compared <= policy.shadowRate
}

/** The test of each gate. A fact that is not there closes the gate. */
const GATE_CHECKS: Record<Gate, GateCheck> = {
  expand_applied: f => f.expandApplied === true,
  writers_ready: f => allDone(f.writers?.registered, f.writers?.ready),
  old_builds_drained: f => f.oldBuildsDrained === true,
  jobs_succeeded: f => allDone(f.jobs?.total, f.jobs?.succeeded),
  backfill_finalized: f => f.rowsRemaining === 0,
  invariants_passed: f => f.invariantsPassed === true,
  offline_mismatches: (f, p) =>
    f.offlineMismatches != null && f.offlineMismatches <= p.offlineBudget,
  full_diff_passed: (f, p) => !p.fullDiff || f.fullDiffPassed === true,
  shadow_mismatches: shadowOpen,
  reads_at_100: f => f.readPercent === 100,
  reverse_verify_running: f => f.reverseVerifyRunning === true,
  soak_elapsed: (f, p) => f.soakHoursElapsed != null && f.soakHoursElapsed >= p.soakHours,
  reverse_mismatches: f => f.reverseMismatches === 0,
  reference_scan_clean: f => f.referenceCount === 0,
  cleanup_deployed: f => f.cleanupDeployed === true,
  drop_applied: f => f.dropApplied === true,
  flag_archived: f => f.flagArchived === true,
  scaffolding_removed: f => f.scaffoldingRemoved === true,
}

/** True when the facts open the gate. A fact that is not there closes it. */
export function gateOpen(gate: Gate, facts: Facts, policy: VerifyPolicy): boolean {
  // A gate that is not in the table has no result, as the switch of the first version gave.
  if (typeof gate !== 'string' || !Object.hasOwn(GATE_CHECKS, gate)) return undefined as never
  return GATE_CHECKS[gate](facts, policy)
}

/** The phase after `phase`, or null at the end. */
export function nextPhase(phase: Phase): Phase | null {
  const index = (PHASES as readonly string[]).indexOf(phase)
  return index < 0 ? null : (PHASES[index + 1] ?? null)
}

/** What an action reads: the state, the request, the policy and the kind of the actor. */
interface Step {
  state: MigrationState
  request: TransitionRequest
  policy: VerifyPolicy
  person: boolean
}

type Refusal = { ok: false; code: TransitionCode; missing?: Gate[] }

const refuse = (code: TransitionCode): Refusal => ({ ok: false, code })

/** The refusals of an advance that need no fact: the edge, the status and the actor. */
function advanceRefusal({ state, person }: Step, to: Phase): Refusal | null {
  if (nextPhase(state.phase) !== to) return refuse('not_next')
  if (state.status !== 'active') return refuse('not_active')
  if (!person && !AUTOMATION_OK.includes(to)) return refuse('person_required')
  return null
}

function gateRefusal({ request, policy }: Step, to: Phase): Refusal | null {
  const facts = request.facts ?? {}
  const gates = GATES[to as Exclude<ForwardPhase, 'planned'>]
  const missing = gates.filter(gate => !gateOpen(gate, facts, policy))
  return missing.length > 0 ? { ok: false, code: 'gate_failed', missing } : null
}

function approvalRefusal({ request }: Step, to: Phase): Refusal | null {
  if (!APPROVAL.includes(to)) return null
  if (!request.approval) return refuse('approval_required')
  return request.approval.by === request.actor.id ? refuse('self_approval') : null
}

function advance(step: Step): TransitionResult {
  const { to } = step.request
  if (to === undefined || !ALL_PHASES.includes(to)) return refuse('unknown_phase')
  return (
    advanceRefusal(step, to) ??
    gateRefusal(step, to) ??
    approvalRefusal(step, to) ?? { ok: true, phase: to, status: 'active' }
  )
}

function retreat({ state, request }: Step): TransitionResult {
  const { to } = request
  if (to === undefined || !ALL_PHASES.includes(to)) return refuse('unknown_phase')
  if (!(RETREATS[state.phase] ?? []).includes(to)) return refuse('no_edge')
  return { ok: true, phase: to, status: state.status }
}

function rollback({ state, person }: Step): TransitionResult {
  if (!ROLLBACK_FROM.includes(state.phase)) return refuse('no_edge')
  if (!person) return refuse('person_required')
  return { ok: true, phase: 'rolled_back', status: 'active' }
}

function pause({ state }: Step): TransitionResult {
  if (state.status !== 'active') return refuse('bad_status')
  return { ok: true, phase: state.phase, status: 'paused' }
}

function fail({ state }: Step): TransitionResult {
  if (state.status === 'failed') return refuse('bad_status')
  return { ok: true, phase: state.phase, status: 'failed' }
}

/** Resume takes a paused migration, and retry takes a failed one. Only a person does it. */
const reactivate =
  (from: 'paused' | 'failed') =>
  ({ state, person }: Step): TransitionResult => {
    if (state.status !== from) return refuse('bad_status')
    if (!person) return refuse('person_required')
    return { ok: true, phase: state.phase, status: 'active' }
  }

const ACTIONS: Record<Action, (step: Step) => TransitionResult> = {
  advance,
  retreat,
  rollback,
  pause,
  fail,
  resume: reactivate('paused'),
  retry: reactivate('failed'),
}

const ACTION_NAMES: readonly string[] = Object.keys(ACTIONS)

/**
 * The phase machine. It is pure: the caller reads the facts and writes the result.
 *
 * A person moves a migration forward. Automation takes only the edges that do not change what
 * the app reads or writes, and the edges back.
 */
export function transition(
  state: MigrationState,
  request: TransitionRequest,
  policy: VerifyPolicy,
): TransitionResult {
  const { phase, status } = state
  const { action, actor } = request
  if (!ALL_PHASES.includes(phase) || !(STATUSES as readonly string[]).includes(status)) {
    return refuse('unknown_phase')
  }
  if (!ACTION_NAMES.includes(action)) return refuse('unknown_action')
  if (TERMINAL.includes(phase)) return refuse('terminal')
  return ACTIONS[action]({ state, request, policy, person: actor.kind === 'person' })
}
