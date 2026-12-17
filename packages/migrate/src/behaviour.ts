import type { Behaviour, Phase, Status } from './types.js'

type Core = Omit<Behaviour, 'backfill'>

const OLD_ONLY: Core = { write: 'old', authority: 'old', read: 'old' }
const BOTH_OLD: Core = { write: 'both', authority: 'old', read: 'old' }

const isSide = (variant: string | null): variant is 'shadow' | 'new' =>
  variant === 'shadow' || variant === 'new'

/** The read mode and the write mode of each phase. The flag selects the read mode in some. */
const CORES = new Map<string, (variant: string | null) => Core>([
  ['planned', () => OLD_ONLY],
  ['expanded', () => OLD_ONLY],
  ['rolled_back', () => OLD_ONLY],
  ['dual_writing', () => BOTH_OLD],
  ['backfilling', () => BOTH_OLD],
  ['backfilled', () => BOTH_OLD],
  ['verifying', variant => ({ ...BOTH_OLD, read: isSide(variant) ? 'shadow' : 'old' })],
  ['reads_ramping', variant => ({ ...BOTH_OLD, read: isSide(variant) ? variant : 'old' })],
  [
    'cut_over',
    variant => ({ write: 'both', authority: 'new', read: isSide(variant) ? 'new' : 'old' }),
  ],
  [
    'soaking',
    variant => ({ write: 'both', authority: 'new', read: isSide(variant) ? 'new' : 'old' }),
  ],
])

const NEW_ONLY: Core = { write: 'new', authority: 'new', read: 'new' }

/**
 * What the app does in a phase. `variant` is the variation of the managed flag of the
 * migration (`old`, `shadow` or `new`), or null when the flag store gives no answer.
 *
 * The phase sets the write mode. The flag only selects the read mode, and only in the phases
 * that have a choice. With no answer from the flag, the app reads the old side.
 */
export function behaviour(phase: Phase, status: Status, variant: string | null): Behaviour {
  const backfill = phase === 'backfilling' && status === 'active'
  return { ...(CORES.get(phase)?.(variant) ?? NEW_ONLY), backfill }
}
