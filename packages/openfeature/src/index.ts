import { evaluate } from '@benchdog-ts/core'
import type {
  Benchdog,
  EvaluationResult,
  FlagDeclarations,
  FlagType,
  GroupRegistry,
  Json,
} from '@benchdog-ts/core'
import type { BrowserClient } from '@benchdog-ts/client'
import { ErrorCode } from '@openfeature/core'
import type { EvaluationContext, JsonValue, ResolutionDetails } from '@openfeature/core'

const ERRORS: Record<string, ErrorCode> = {
  FLAG_NOT_FOUND: ErrorCode.FLAG_NOT_FOUND,
  TYPE_MISMATCH: ErrorCode.TYPE_MISMATCH,
  INVALID_FLAG: ErrorCode.GENERAL,
}

/** The OpenFeature context as a Benchdog actor: `targetingKey` is the id, the rest are attributes. */
function actorOf(context: EvaluationContext) {
  const { targetingKey, ...attributes } = context
  return targetingKey
    ? { actor: { id: targetingKey, attributes: attributes as Record<string, Json> } }
    : {}
}

interface ServerRequest<T> {
  key: string
  defaultValue: T
  context: EvaluationContext
  type: FlagType
}

/** The details of an evaluation that ended with an error. */
function errorDetails<T>(defaultValue: T, result: EvaluationResult<T>): ResolutionDetails<T> {
  return {
    value: defaultValue,
    reason: 'ERROR',
    errorCode: ERRORS[result.errorCode ?? ''] ?? ErrorCode.GENERAL,
  }
}

/** The details of an evaluation that did not end with an error. */
function detailsOf<T>(result: EvaluationResult<T>): ResolutionDetails<T> {
  return {
    value: result.value,
    reason: result.reason,
    ...(result.variation ? { variant: result.variation } : {}),
    flagMetadata: {
      gate: result.gate ?? '',
      ...(result.ruleId ? { ruleId: result.ruleId } : {}),
    },
  }
}

/**
 * An OpenFeature server provider. It evaluates from the snapshot of a Benchdog client, so an
 * evaluation does no I/O:
 *
 * ```ts
 * await OpenFeature.setProviderAndWait(new BenchdogServerProvider(benchdog, { groups }))
 * ```
 */
export class BenchdogServerProvider {
  readonly metadata = { name: 'benchdog' } as const
  readonly runsOn = 'server' as const
  readonly #benchdog: Benchdog<FlagDeclarations>
  readonly #groups: GroupRegistry

  constructor(benchdog: Benchdog<FlagDeclarations>, options: { groups?: GroupRegistry } = {}) {
    this.#benchdog = benchdog
    this.#groups = options.groups ?? {}
  }

  initialize(): Promise<void> {
    return this.#benchdog.ready()
  }

  #resolve<T>(request: ServerRequest<T>): ResolutionDetails<T> {
    const { key, defaultValue, context, type } = request
    const result = evaluate(this.#benchdog.snapshot, key, actorOf(context), defaultValue, {
      expectedType: type,
      groups: this.#groups,
    })
    return result.reason === 'ERROR' ? errorDetails(defaultValue, result) : detailsOf(result)
  }

  resolveBooleanEvaluation(key: string, defaultValue: boolean, context: EvaluationContext) {
    return Promise.resolve(this.#resolve({ key, defaultValue, context, type: 'boolean' }))
  }

  resolveStringEvaluation(key: string, defaultValue: string, context: EvaluationContext) {
    return Promise.resolve(this.#resolve({ key, defaultValue, context, type: 'string' }))
  }

  resolveNumberEvaluation(key: string, defaultValue: number, context: EvaluationContext) {
    return Promise.resolve(this.#resolve({ key, defaultValue, context, type: 'number' }))
  }

  resolveObjectEvaluation<T extends JsonValue>(
    key: string,
    defaultValue: T,
    context: EvaluationContext,
  ) {
    return Promise.resolve(this.#resolve({ key, defaultValue, context, type: 'object' }))
  }
}

const PRIMITIVE_TYPES: readonly FlagType[] = ['boolean', 'string', 'number']

const typeOf = (value: unknown): FlagType | undefined => {
  if (value === null) return undefined
  const found = PRIMITIVE_TYPES.find(type => type === typeof value)
  if (found) return found
  return typeof value === 'object' ? 'object' : undefined
}

interface WebRequest<T> {
  key: string
  defaultValue: T
  type: FlagType
}

/**
 * An OpenFeature web provider. The server evaluated the flags for the user, so this provider only
 * reads the payload of the Benchdog browser client. The reason is `CACHED`.
 */
export class BenchdogWebProvider {
  readonly metadata = { name: 'benchdog' } as const
  readonly runsOn = 'client' as const
  readonly #client: BrowserClient<FlagDeclarations>

  constructor(client: BrowserClient<FlagDeclarations>) {
    this.#client = client
  }

  initialize(): Promise<void> {
    return this.#client.ready()
  }

  #resolve<T>(request: WebRequest<T>): ResolutionDetails<T> {
    const { key, defaultValue, type } = request
    const entry = this.#client.payload?.flags[key]
    if (!entry) return { value: defaultValue, reason: 'ERROR', errorCode: ErrorCode.FLAG_NOT_FOUND }
    const value = this.#valueOf(key, entry.value)
    if (typeOf(value) !== type)
      return { value: defaultValue, reason: 'ERROR', errorCode: ErrorCode.TYPE_MISMATCH }
    return {
      value: value as T,
      reason: 'CACHED',
      ...(entry.variation ? { variant: entry.variation } : {}),
    }
  }

  /** The override of a flag if there is one, else the value of the payload. */
  #valueOf(key: string, served: unknown): unknown {
    const overrides = this.#client.overrides()
    return key in overrides ? overrides[key] : served
  }

  resolveBooleanEvaluation(key: string, defaultValue: boolean) {
    return this.#resolve({ key, defaultValue, type: 'boolean' })
  }

  resolveStringEvaluation(key: string, defaultValue: string) {
    return this.#resolve({ key, defaultValue, type: 'string' })
  }

  resolveNumberEvaluation(key: string, defaultValue: number) {
    return this.#resolve({ key, defaultValue, type: 'number' })
  }

  resolveObjectEvaluation<T extends JsonValue>(key: string, defaultValue: T) {
    return this.#resolve({ key, defaultValue, type: 'object' })
  }
}
