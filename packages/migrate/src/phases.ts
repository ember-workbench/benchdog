import { PHASES, STATUSES } from './types.js'
import type {
  Facts,
  ForwardPhase,
  Gate,
  MigrationState,
  Phase,
  TransitionRequest,
  TransitionResult,
  VerifyPolicy,
} from './types.js'

const ALL_PHASES: readonly string[] = [...PHASES, 'rolled_back']
const TERMINAL: readonly string[] = ['closed', 'rolled_back']
const ACTIONS: readonly string[] = [
  'advance',
  'retreat',
  'rollback',
  'pause',
  'resume',
  'fail',
  'retry',
]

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

/** True when the facts open the gate. A fact that is not there closes it. */
export function gateOpen(gate: Gate, facts: Facts, policy: VerifyPolicy): boolean {
  switch (gate) {
    case 'expand_applied':
      return facts.expandApplied === true
    case 'writers_ready': {
      const w = facts.writers
      return w != null && w.registered >= 1 && w.ready === w.registered
    }
    case 'old_builds_drained':
      return facts.oldBuildsDrained === true
    case 'jobs_succeeded': {
      const j = facts.jobs
      return j != null && j.total >= 1 && j.succeeded === j.total
    }
    case 'backfill_finalized':
      return facts.rowsRemaining === 0
    case 'invariants_passed':
      return facts.invariantsPassed === true
    case 'offline_mismatches':
      return facts.offlineMismatches != null && facts.offlineMismatches <= policy.offlineBudget
    case 'full_diff_passed':
      return !policy.fullDiff || facts.fullDiffPassed === true
    case 'shadow_mismatches': {
      if (!policy.shadowReads) return true
      const s = facts.shadow
      if (s == null || s.compared < policy.minSamples) return false
      return s.compared === 0 || s.mismatches / s.compared <= policy.shadowRate
    }
    case 'reads_at_100':
      return facts.readPercent === 100
    case 'reverse_verify_running':
      return facts.reverseVerifyRunning === true
    case 'soak_elapsed':
      return facts.soakHoursElapsed != null && facts.soakHoursElapsed >= policy.soakHours
    case 'reverse_mismatches':
      return facts.reverseMismatches === 0
    case 'reference_scan_clean':
      return facts.referenceCount === 0
    case 'cleanup_deployed':
      return facts.cleanupDeployed === true
    case 'drop_applied':
      return facts.dropApplied === true
    case 'flag_archived':
      return facts.flagArchived === true
    case 'scaffolding_removed':
      return facts.scaffoldingRemoved === true
  }
}

/** The phase after `phase`, or null at the end. */
export function nextPhase(phase: Phase): Phase | null {
  const index = (PHASES as readonly string[]).indexOf(phase)
  return index < 0 ? null : (PHASES[index + 1] ?? null)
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
  const { action, actor, to } = request
  if (!ALL_PHASES.includes(phase) || !(STATUSES as readonly string[]).includes(status)) {
    return { ok: false, code: 'unknown_phase' }
  }
  if (!ACTIONS.includes(action)) return { ok: false, code: 'unknown_action' }
  if (TERMINAL.includes(phase)) return { ok: false, code: 'terminal' }
  const person = actor.kind === 'person'

  switch (action) {
    case 'advance': {
      if (to === undefined || !ALL_PHASES.includes(to)) return { ok: false, code: 'unknown_phase' }
      if (nextPhase(phase) !== to) return { ok: false, code: 'not_next' }
      if (status !== 'active') return { ok: false, code: 'not_active' }
      if (!person && !AUTOMATION_OK.includes(to)) return { ok: false, code: 'person_required' }
      const facts = request.facts ?? {}
      const gates = GATES[to as Exclude<ForwardPhase, 'planned'>]
      const missing = gates.filter(gate => !gateOpen(gate, facts, policy))
      if (missing.length > 0) return { ok: false, code: 'gate_failed', missing }
      if (APPROVAL.includes(to)) {
        if (!request.approval) return { ok: false, code: 'approval_required' }
        if (request.approval.by === actor.id) return { ok: false, code: 'self_approval' }
      }
      return { ok: true, phase: to, status: 'active' }
    }
    case 'retreat': {
      if (to === undefined || !ALL_PHASES.includes(to)) return { ok: false, code: 'unknown_phase' }
      if (!(RETREATS[phase] ?? []).includes(to)) return { ok: false, code: 'no_edge' }
      return { ok: true, phase: to, status }
    }
    case 'rollback':
      if (!ROLLBACK_FROM.includes(phase)) return { ok: false, code: 'no_edge' }
      if (!person) return { ok: false, code: 'person_required' }
      return { ok: true, phase: 'rolled_back', status: 'active' }
    case 'pause':
      if (status !== 'active') return { ok: false, code: 'bad_status' }
      return { ok: true, phase, status: 'paused' }
    case 'fail':
      if (status === 'failed') return { ok: false, code: 'bad_status' }
      return { ok: true, phase, status: 'failed' }
    case 'resume':
    case 'retry':
      if (status !== (action === 'resume' ? 'paused' : 'failed')) {
        return { ok: false, code: 'bad_status' }
      }
      if (!person) return { ok: false, code: 'person_required' }
      return { ok: true, phase, status: 'active' }
  }
}
