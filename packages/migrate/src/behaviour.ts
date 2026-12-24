import type { Behaviour, Phase, ReadMode, Status } from './types.js'

/**
 * What the app does in a phase. `variant` is the variation of the managed flag of the
 * migration (`old`, `shadow` or `new`), or null when the flag store gives no answer.
 *
 * The phase sets the write mode. The flag only selects the read mode, and only in the phases
 * that have a choice. With no answer from the flag, the app reads the old side.
 */
export function behaviour(phase: Phase, status: Status, variant: string | null): Behaviour {
  const backfill = phase === 'backfilling' && status === 'active'
  switch (phase) {
    case 'planned':
    case 'expanded':
    case 'rolled_back':
      return { write: 'old', authority: 'old', read: 'old', backfill }
    case 'dual_writing':
    case 'backfilling':
    case 'backfilled':
      return { write: 'both', authority: 'old', read: 'old', backfill }
    case 'verifying': {
      const read: ReadMode = variant === 'shadow' || variant === 'new' ? 'shadow' : 'old'
      return { write: 'both', authority: 'old', read, backfill }
    }
    case 'reads_ramping': {
      const read: ReadMode = variant === 'shadow' || variant === 'new' ? variant : 'old'
      return { write: 'both', authority: 'old', read, backfill }
    }
    case 'cut_over':
    case 'soaking': {
      const read: ReadMode = variant === 'shadow' || variant === 'new' ? 'new' : 'old'
      return { write: 'both', authority: 'new', read, backfill }
    }
    default:
      return { write: 'new', authority: 'new', read: 'new', backfill }
  }
}
