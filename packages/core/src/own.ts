/**
 * The value of a key that a user picked, or `undefined` for a name that only `Object.prototype`
 * gives (`constructor`, `toString`). `constructor` is a valid flag key.
 */
export const own = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined =>
  key in Object.prototype && !Object.hasOwn(record, key) ? undefined : record[key]
