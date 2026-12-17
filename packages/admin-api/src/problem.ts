export type Code =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PRECONDITION_FAILED'
  | 'INVALID'
  | 'CAPABILITY_MISSING'

export class Problem extends Error {
  constructor(
    readonly status: number,
    readonly code: Code,
    message: string,
  ) {
    super(message)
  }
}

export const invalid = (message: string) => new Problem(422, 'INVALID', message)
