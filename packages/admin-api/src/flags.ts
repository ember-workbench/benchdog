import type { Flag, FlagSet } from '@benchdog-ts/core'

/**
 * The flag of a set with this key, or `undefined`. `constructor` is a valid key, and each object
 * has that name from `Object.prototype`. Such a name is a flag only when the set has it.
 */
export const flagOf = ({ flags }: FlagSet, key: string): Flag | undefined =>
  key in Object.prototype && !Object.hasOwn(flags, key) ? undefined : flags[key]
