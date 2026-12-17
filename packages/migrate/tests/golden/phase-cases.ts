/**
 * The calls of the phase machine that the golden test pins: each gate against many sets of
 * facts and policies, and the transitions over a grid of states, actions, actors and facts.
 */
import { gateOpen, nextPhase, transition } from '../../src/phases.js'
import { PHASES } from '../../src/types.js'
import type { Facts, Gate, VerifyPolicy } from '../../src/types.js'

const GATE_NAMES: Gate[] = [
  'expand_applied',
  'writers_ready',
  'old_builds_drained',
  'jobs_succeeded',
  'backfill_finalized',
  'invariants_passed',
  'offline_mismatches',
  'full_diff_passed',
  'shadow_mismatches',
  'reads_at_100',
  'reverse_verify_running',
  'soak_elapsed',
  'reverse_mismatches',
  'reference_scan_clean',
  'cleanup_deployed',
  'drop_applied',
  'flag_archived',
  'scaffolding_removed',
]

const GOOD: Facts = {
  expandApplied: true,
  writers: { registered: 2, ready: 2 },
  oldBuildsDrained: true,
  jobs: { total: 3, succeeded: 3 },
  rowsRemaining: 0,
  invariantsPassed: true,
  offlineMismatches: 0,
  fullDiffPassed: true,
  shadow: { compared: 1000, mismatches: 0 },
  readPercent: 100,
  reverseVerifyRunning: true,
  soakHoursElapsed: 48,
  reverseMismatches: 0,
  referenceCount: 0,
  cleanupDeployed: true,
  dropApplied: true,
  flagArchived: true,
  scaffoldingRemoved: true,
}

const FACTS: Facts[] = [
  {},
  GOOD,
  { expandApplied: false, oldBuildsDrained: false, invariantsPassed: false },
  { expandApplied: null, writers: null, jobs: null, shadow: null },
  { writers: { registered: 0, ready: 0 }, jobs: { total: 0, succeeded: 0 } },
  { writers: { registered: 2, ready: 1 }, jobs: { total: 3, succeeded: 2 } },
  { writers: { registered: 1, ready: 1 }, jobs: { total: 1, succeeded: 1 } },
  { rowsRemaining: 5, readPercent: 99, reverseMismatches: 3, referenceCount: 2 },
  { rowsRemaining: null, readPercent: null, reverseMismatches: null, referenceCount: null },
  { offlineMismatches: 1, soakHoursElapsed: 24, shadow: { compared: 100, mismatches: 1 } },
  { offlineMismatches: 2, soakHoursElapsed: 23, shadow: { compared: 100, mismatches: 5 } },
  { offlineMismatches: null, soakHoursElapsed: null, fullDiffPassed: false },
  { shadow: { compared: 0, mismatches: 0 } },
  { shadow: { compared: 50, mismatches: 0 } },
  { shadow: { compared: 10, mismatches: 1 } },
  { shadow: { compared: 10, mismatches: 0 } },
  { ...GOOD, dropApplied: false, flagArchived: false },
  { ...GOOD, scaffoldingRemoved: null, cleanupDeployed: false },
  { ...GOOD, reverseVerifyRunning: false },
  { ...GOOD, readPercent: 100.5 },
]

const POLICIES: VerifyPolicy[] = [
  {
    fullDiff: true,
    shadowReads: true,
    minSamples: 100,
    offlineBudget: 0,
    shadowRate: 0.001,
    soakHours: 24,
  },
  {
    fullDiff: false,
    shadowReads: false,
    minSamples: 0,
    offlineBudget: 1,
    shadowRate: 0.1,
    soakHours: 0,
  },
  {
    fullDiff: false,
    shadowReads: true,
    minSamples: 0,
    offlineBudget: 2,
    shadowRate: 0.1,
    soakHours: 48,
  },
  {
    fullDiff: true,
    shadowReads: true,
    minSamples: 10,
    offlineBudget: 0,
    shadowRate: 0,
    soakHours: 1,
  },
]

const PHASE_VALUES: (string | undefined)[] = [...PHASES, 'rolled_back', 'bogus', undefined]
const STATUS_VALUES = ['active', 'paused', 'failed', 'bogus']
const ACTION_VALUES = [
  'advance',
  'retreat',
  'rollback',
  'pause',
  'resume',
  'fail',
  'retry',
  'bogus',
]
const ACTORS = [
  { kind: 'person', id: 'ann' },
  { kind: 'automation', id: 'bot' },
]
const APPROVALS = [undefined, null, { by: 'ann' }, { by: 'bob' }]
const TRANSITION_FACTS: (Facts | null | undefined)[] = [undefined, null, {}, GOOD]

type Call = [string, () => unknown]

export const PHASE_CASES: Call[] = []

GATE_NAMES.forEach(gate => {
  PHASE_CASES.push([
    `gate:${gate}`,
    () => FACTS.map(facts => POLICIES.map(policy => gateOpen(gate, facts, policy))),
  ])
})

PHASE_CASES.push(['next', () => [...PHASES, 'rolled_back'].map(phase => nextPhase(phase as never))])

for (const phase of PHASE_VALUES) {
  for (const status of STATUS_VALUES) {
    for (const action of ACTION_VALUES) {
      PHASE_CASES.push([
        `transition:${String(phase)}:${status}:${action}`,
        () => {
          const results: unknown[] = []
          let n = 0
          for (const to of PHASE_VALUES) {
            for (const actor of ACTORS) {
              const approvals = action === 'advance' ? APPROVALS : [undefined]
              const factSets = action === 'advance' ? TRANSITION_FACTS : [undefined]
              for (const approval of approvals) {
                for (const facts of factSets) {
                  results.push(
                    transition(
                      { phase, status } as never,
                      { action, to, actor, approval, facts } as never,
                      POLICIES[n++ % POLICIES.length]!,
                    ),
                  )
                }
              }
            }
          }
          return results
        },
      ])
    }
  }
}
