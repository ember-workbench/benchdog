/** An adapter pair or a shape that this version of the compiler does not write. */
export class UnsupportedError extends Error {
  readonly code = 'unsupported'
}
