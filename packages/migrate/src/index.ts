/** The version of the Migrate spec that this core implements (`spec/MIGRATE_VERSION`). */
export const MIGRATE_SPEC_VERSION = '1'

export * from './types.js'
export {
  APPROVAL,
  AUTOMATION_OK,
  GATES,
  RETREATS,
  ROLLBACK_FROM,
  gateOpen,
  nextPhase,
  transition,
} from './phases.js'
export { behaviour } from './behaviour.js'
export { CAPABILITIES } from './capabilities.js'
export { backfillConfig, sourceStore, targetStore, validatePlan, verifyPolicy } from './plan.js'
export { nextBatch } from './backfill.js'
export { compareValues } from './compare.js'
export type {
  MigrationAction,
  MigrationActionInput,
  MigrationAttest,
  MigrationCheck,
  MigrationDetail,
  MigrationEvent,
  MigrationGate,
  MigrationJob,
  MigrationRefusal,
  MigrationSummary,
} from './admin.js'
