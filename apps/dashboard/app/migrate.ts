// The words of the Migrations pages: the names of the phases and the gates, and the text of each
// refusal of the phase machine.
import type {
  Behaviour,
  ForwardPhase,
  Gate,
  MigrationAttest,
  MigrationSummary,
  Phase,
} from '@benchdog-ts/migrate'

/** The phases of a migration, in order. `rolled_back` is the second end state. */
export const PHASE_LABEL: Record<ForwardPhase, string> = {
  planned: 'Planned',
  expanded: 'Expanded',
  dual_writing: 'Dual writing',
  backfilling: 'Backfilling',
  backfilled: 'Backfilled',
  verifying: 'Verifying',
  reads_ramping: 'Reads ramping',
  cut_over: 'Cut over',
  soaking: 'Soaking',
  cleanup_merged: 'Cleanup merged',
  contracted: 'Contracted',
  closed: 'Closed',
}

export const FORWARD_PHASES = Object.keys(PHASE_LABEL) as ForwardPhase[]

export const phaseLabel = (phase: Phase | null): string =>
  phase === null ? '' : phase === 'rolled_back' ? 'Rolled back' : PHASE_LABEL[phase]

/** What each gate asks for. */
export const GATE_LABEL: Record<Gate, string> = {
  expand_applied: 'The expand migration is applied',
  writers_ready: 'All app processes can write to both sides',
  old_builds_drained: 'No old build of the app runs',
  jobs_succeeded: 'The backfill jobs are complete',
  backfill_finalized: 'The backfill is final: no rows remain',
  invariants_passed: 'The invariants pass',
  offline_mismatches: 'The offline mismatches are in the budget',
  full_diff_passed: 'The full diff passes',
  shadow_mismatches: 'The shadow reads match',
  reads_at_100: 'All reads use the new side',
  reverse_verify_running: 'The reverse verify runs',
  soak_elapsed: 'The soak time is over',
  reverse_mismatches: 'The reverse verify finds no mismatch',
  reference_scan_clean: 'No code refers to the old columns',
  cleanup_deployed: 'The cleanup is deployed',
  drop_applied: 'The old columns are dropped',
  flag_archived: 'The flag is archived',
  scaffolding_removed: 'The scaffolding is removed',
}

export const gateLabel = (name: string): string =>
  (GATE_LABEL as Record<string, string>)[name] ?? name

/** The gates that a person opens with a statement in the action. The database does not show them. */
const ATTESTED: Record<string, keyof MigrationAttest> = {
  reference_scan_clean: 'referenceCount',
  flag_archived: 'flagArchived',
  scaffolding_removed: 'scaffoldingRemoved',
}

export const isAttested = (name: string): boolean => name in ATTESTED

/** Why the phase machine refused an action, for each code. */
const REFUSAL: Record<string, string> = {
  gate_failed: 'Some gates of the next phase are closed.',
  approval_required: 'The next phase needs the approval of a second person. Request approval.',
  self_approval: 'You cannot approve your own request. A second person must approve it.',
  not_active: 'The migration is not active. Resume it or retry it first.',
  person_required: 'Only a person can do this action.',
  no_edge: 'The migration cannot go to that phase from this phase.',
  not_next: 'That phase is not the next phase.',
  terminal: 'The migration is at its end. No action can change it.',
  bad_status: 'The status of the migration does not permit this action.',
  no_request: 'No request waits for approval.',
  no_approval_needed: 'The next phase does not need approval. Advance the migration.',
  not_ramping: 'The read ramp can change only in the active Reads ramping phase.',
  conflict: 'Another change came first. Load the page again, then try again.',
}

/** A refusal in plain words. A `gate_failed` has the labels of its closed gates. */
export function refusalText(refusal: string, missing: string[] = []): string {
  const text = REFUSAL[refusal] ?? `The phase machine refused the action (${refusal}).`
  return refusal === 'gate_failed' && missing.length
    ? `These gates are closed: ${missing.map(gateLabel).join('; ')}.`
    : text
}

const WRITE = { old: 'the old side', both: 'both sides', new: 'the new side' } as const
const SIDE = { old: 'the old side', new: 'the new side' } as const
const READ = {
  old: 'the old side',
  shadow: 'the old side, and compares with the new side',
  new: 'the new side',
} as const

/** What the app does now, in three sentences. */
export function behaviourText(b: Behaviour): string[] {
  return [
    `The app writes to ${WRITE[b.write]}.`,
    `It reads from ${READ[b.read]}.`,
    `On a conflict, ${SIDE[b.authority]} is correct.`,
  ]
}

/** A time of the API as `2026-12-01 09:30 UTC`. */
export const when = (at: string | null): string =>
  at === null ? '–' : at.replace('T', ' ').replace(/(:\d\d)(\.\d+)?Z$/, ' UTC')

const count = new Intl.NumberFormat('en-US')
export const number = (n: number): string => count.format(n)

/** The rows of a backfill: `1,200 of 4,000 rows (30%)`, or `1,200 rows` with no total. */
export function rowsText(done: number, total: number | null): string {
  if (total === null) return `${number(done)} rows`
  return `${number(done)} of ${number(total)} rows (${percentOf(done, total)}%)`
}

export const percentOf = (done: number, total: number | null): number =>
  total === null || total <= 0 ? 0 : Math.min(100, Math.floor((done / total) * 100))

/** `2 of 4 gates open`, or an empty text at the end. */
export function gatesText(m: Pick<MigrationSummary, 'gates'>): string {
  const open = m.gates.filter(gate => gate.open).length
  return m.gates.length ? `${open} of ${m.gates.length} gates open` : ''
}

/** Does this migration need a person: a request that waits, or a status that is not active? */
export const needsAttention = (m: Pick<MigrationSummary, 'status' | 'pendingRequest'>): boolean =>
  m.status !== 'active' || m.pendingRequest !== null
