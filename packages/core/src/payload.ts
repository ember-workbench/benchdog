import { evaluate } from './evaluate.js'
import type { EvaluateOptions } from './evaluate.js'
import type { ObserveRules } from './redact.js'
import type { Context, FlagSet, Json } from './types.js'

/** The flag values for one actor, for a browser (SPEC section 9). */
export interface ClientPayload {
  environment?: string
  generatedAt: string
  flags: Record<string, { value: Json; variation: string | null }>
  /** The Observe rules: redaction and replay masks (OBSERVE.md section 7). */
  rules?: ObserveRules
}

/** The tag that makes a flag visible to browsers. */
export const CLIENT_TAG = 'client'

function clientFlags(
  flagSet: FlagSet,
  context: Context,
  options: EvaluateOptions,
): ClientPayload['flags'] {
  const flags: ClientPayload['flags'] = {}
  for (const [key, flag] of Object.entries(flagSet.flags)) {
    if (!flag.tags?.includes(CLIENT_TAG)) continue
    const { value, variation } = evaluate<Json>(flagSet, key, context, null, options)
    flags[key] = { value, variation }
  }
  return flags
}

/**
 * Evaluates the flags with the `client` tag for one context. The rules and the other actors
 * stay on the server. `options.rules` adds the Observe rules to the payload.
 */
export function clientPayload(
  flagSet: FlagSet,
  context: Context,
  options: Omit<EvaluateOptions, 'expectedType'> & { rules?: ObserveRules } = {},
): ClientPayload {
  const now = (options.clock ?? Date.now)()
  const flags = clientFlags(flagSet, context, { ...options, clock: () => now })
  return {
    ...(flagSet.environment === undefined ? {} : { environment: flagSet.environment }),
    generatedAt: new Date(now).toISOString().replace(/\.000Z$/, 'Z'),
    flags,
    ...(options.rules === undefined ? {} : { rules: options.rules }),
  }
}
