import type { Gate, TransitionCode } from '@benchdog-ts/migrate'

/** An error of the runtime: a manifest that is not there, a value that is not valid. */
export class MigrateError extends Error {
  override name = 'MigrateError'
}

/** The codes of a refusal: the codes of the phase machine, and the codes of the control. */
export type RefusalCode =
  | TransitionCode
  | 'conflict'
  | 'no_request'
  | 'no_approval_needed'
  | 'not_ramping'
  | 'not_contracted'

/** The phase machine, or the control, refused an action. */
export class Refused extends MigrateError {
  override name = 'Refused'
  readonly code: RefusalCode
  /** The closed gates of a `gate_failed`. */
  readonly missing: Gate[]

  constructor(result: { code: RefusalCode; missing?: Gate[] }) {
    const missing = result.missing ?? []
    super(
      `The phase machine refused the action: ${result.code}${missing.length > 0 ? ` (${missing.join(', ')})` : ''}`,
    )
    this.code = result.code
    this.missing = missing
  }
}
