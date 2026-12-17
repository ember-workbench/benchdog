import type { Plan } from '../types.js'
import type { MigrationRef } from './manifest.js'
import type { TriggerSql } from './triggers.js'

/** What the writer of a native migration reads: the plan, its hash and the options of the migrator. */
export interface MigrationInput<Options> {
  plan: Plan
  hash: string
  options: Options
  /** The migration that a last compile wrote, or null. Its version stays. */
  previous: MigrationRef | null
  /** The sync triggers of the plan, or null. */
  triggers?: TriggerSql | null
}
