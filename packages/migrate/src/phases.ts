import { PHASES, STATUSES } from './types.js'
import type {
  Action,
  Facts,
  ForwardPhase,
  Gate,
  MigrationState,
  Phase,
  Status,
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

/** True when `done` counts each of the items, and there is one item or more. */
const allDone = (total: number, done: number): boolean => total >= 1 && done === total

const shadowMatches: GateCheck = ({ shadow }, policy) => {
  if (!policy.shadowReads) return true
  if (shadow == null || shadow.compared < policy.minSamples) return false
  return shadow.compared === 0 || shadow.mismatches / shadow.compared <= policy.shadowRate
}

/** What opens each gate. A fact that is not there closes it. */
const GATE_CHECKS: Readonly<Record<Gate, GateCheck>> = {
  expand_applied: facts => facts.expandApplied === true,
  writers_ready: ({ writers }) => writers != null && allDone(writers.registered, writers.ready),
  old_builds_drained: facts => facts.oldBuildsDrained === true,
  jobs_succeeded: ({ jobs }) => jobs != null && allDone(jobs.total, jobs.succeeded),
  backfill_finalized: facts => facts.rowsRemaining === 0,
  invariants_passed: facts => facts.invariantsPassed === true,
  offline_mismatches: ({ offlineMismatches }, policy) =>
    offlineMismatches != null && offlineMismatches <= policy.offlineBudget,
  full_diff_passed: (facts, policy) => !policy.fullDiff || facts.fullDiffPassed === true,
  shadow_mismatches: shadowMatches,
  reads_at_100: facts => facts.readPercent === 100,
  reverse_verify_running: facts => facts.reverseVerifyRunning === true,
  soak_elapsed: ({ soakHoursElapsed }, policy) =>
    soakHoursElapsed != null && soakHoursElapsed >= policy.soakHours,
  reverse_mismatches: facts => facts.reverseMismatches === 0,
  reference_scan_clean: facts => facts.referenceCount === 0,
  cleanup_deployed: facts => facts.cleanupDeployed === true,
  drop_applied: facts => facts.dropApplied === true,
  flag_archived: facts => facts.flagArchived === true,
  scaffolding_removed: facts => facts.scaffoldingRemoved === true,
}

/** True when the facts open the gate. A fact that is not there closes it. */
export function gateOpen(gate: Gate, facts: Facts, policy: VerifyPolicy): boolean {
  return GATE_CHECKS[gate](facts, policy)
}

/** The phase after `phase`, or null at the end. */
export function nextPhase(phase: Phase): Phase | null {
  const index = (PHASES as readonly string[]).indexOf(phase)
  return index < 0 ? null : (PHASES[index + 1] ?? null)
}

type Move = (
  state: MigrationState,
  request: TransitionRequest,
  policy: VerifyPolicy,
) => TransitionResult

const refuse = (code: TransitionCode): TransitionResult => ({ ok: false, code })

const isPhase = (phase: Phase | undefined): phase is Phase =>
  phase !== undefined && ALL_PHASES.includes(phase)

const isPerson = ({ actor }: TransitionRequest): boolean => actor.kind === 'person'

/** Why the edge to `to` is closed for this request, before the gates. Null when it is open. */
function closedEdge(
  { phase, status }: MigrationState,
  request: TransitionRequest,
  to: Phase,
): TransitionCode | null {
  if (nextPhase(phase) !== to) return 'not_next'
  if (status !== 'active') return 'not_active'
  return isPerson(request) || AUTOMATION_OK.includes(to) ? null : 'person_required'
}

/** Why the approval of an edge is not correct. Null when it is correct, or not necessary. */
function missingApproval(
  { approval, actor }: TransitionRequest,
  to: Phase,
): 'approval_required' | 'self_approval' | null {
  if (!APPROVAL.includes(to)) return null
  if (!approval) return 'approval_required'
  return approval.by === actor.id ? 'self_approval' : null
}

const advance: Move = (state, request, policy) => {
  const { to } = request
  if (!isPhase(to)) return refuse('unknown_phase')
  const closed = closedEdge(state, request, to)
  if (closed) return refuse(closed)
  const facts = request.facts ?? {}
  const gates = GATES[to as Exclude<ForwardPhase, 'planned'>]
  const missing = gates.filter(gate => !gateOpen(gate, facts, policy))
  if (missing.length > 0) return { ok: false, code: 'gate_failed', missing }
  const approval = missingApproval(request, to)
  return approval ? refuse(approval) : { ok: true, phase: to, status: 'active' }
}

const retreat: Move = ({ phase, status }, { to }) => {
  if (!isPhase(to)) return refuse('unknown_phase')
  if (!(RETREATS[phase] ?? []).includes(to)) return refuse('no_edge')
  return { ok: true, phase: to, status }
}

const rollback: Move = ({ phase }, request) => {
  if (!ROLLBACK_FROM.includes(phase)) return refuse('no_edge')
  if (!isPerson(request)) return refuse('person_required')
  return { ok: true, phase: 'rolled_back', status: 'active' }
}

/** A person makes a migration active again that has the status `from`. */
const activate =
  (from: Status): Move =>
  ({ phase, status }, request) => {
    if (status !== from) return refuse('bad_status')
    if (!isPerson(request)) return refuse('person_required')
    return { ok: true, phase, status: 'active' }
  }

const MOVES: Readonly<Record<Action, Move>> = {
  advance,
  retreat,
  rollback,
  pause: ({ phase, status }) =>
    status === 'active' ? { ok: true, phase, status: 'paused' } : refuse('bad_status'),
  resume: activate('paused'),
  fail: ({ phase, status }) =>
    status === 'failed' ? refuse('bad_status') : { ok: true, phase, status: 'failed' },
  retry: activate('failed'),
}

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
  if (!ALL_PHASES.includes(phase) || !(STATUSES as readonly string[]).includes(status)) {
    return refuse('unknown_phase')
  }
  if (!Object.hasOwn(MOVES, request.action)) return refuse('unknown_action')
  if (TERMINAL.includes(phase)) return refuse('terminal')
  return MOVES[request.action](state, request, policy)
}
