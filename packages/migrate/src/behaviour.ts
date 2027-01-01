import type { Behaviour, Phase, ReadMode, Status } from './types.js'

interface Mode extends Pick<Behaviour, 'write' | 'authority'> {
  /** The side that the app reads, from the variation of the managed flag. */
  read: (variant: string | null) => ReadMode
}

const OLD: Mode = { write: 'old', authority: 'old', read: () => 'old' }
const BOTH: Mode = { write: 'both', authority: 'old', read: () => 'old' }
const NEW: Mode = { write: 'new', authority: 'new', read: () => 'new' }

/** True when the flag selects more than the old side. */
const readsNew = (variant: string | null): variant is 'shadow' | 'new' =>
  variant === 'shadow' || variant === 'new'

/** A cut over has the authority of the new side, but the flag can still select the old side. */
const CUT_OVER: Mode = {
  write: 'both',
  authority: 'new',
  read: variant => (readsNew(variant) ? 'new' : 'old'),
}

/** The mode of each phase. A phase that is not here is after the cleanup: see `NEW`. */
const MODES: Partial<Record<Phase, Mode>> = {
  planned: OLD,
  expanded: OLD,
  rolled_back: OLD,
  dual_writing: BOTH,
  backfilling: BOTH,
  backfilled: BOTH,
  verifying: { ...BOTH, read: variant => (readsNew(variant) ? 'shadow' : 'old') },
  reads_ramping: { ...BOTH, read: variant => (readsNew(variant) ? variant : 'old') },
  cut_over: CUT_OVER,
  soaking: CUT_OVER,
}

/**
 * What the app does in a phase. `variant` is the variation of the managed flag of the
 * migration (`old`, `shadow` or `new`), or null when the flag store gives no answer.
 *
 * The phase sets the write mode. The flag only selects the read mode, and only in the phases
 * that have a choice. With no answer from the flag, the app reads the old side.
 */
export function behaviour(phase: Phase, status: Status, variant: string | null): Behaviour {
  const { write, authority, read } = MODES[phase] ?? NEW
  const backfill = phase === 'backfilling' && status === 'active'
  return { write, authority, read: read(variant), backfill }
}
