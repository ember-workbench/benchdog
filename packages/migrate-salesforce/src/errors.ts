/** An option of this package is not valid. */
export class OptionError extends Error {
  override name = 'OptionError'
}

/** Salesforce gave an answer that is not a success. */
export class SalesforceError extends Error {
  override name = 'SalesforceError'
  /** The HTTP status of the answer. */
  readonly status: number
  /** The `errorCode` or the `error` of the body, when the body has one. */
  readonly errorCode: string | null
  /** The body of the answer, as text. */
  readonly body: string

  constructor(status: number, body: string, context: string) {
    const { code, message } = readError(body)
    super(`${context}: HTTP ${status}${code ? ` ${code}` : ''}${message ? `: ${message}` : ''}`)
    this.status = status
    this.errorCode = code
    this.body = body
  }
}

function readError(body: string): { code: string | null; message: string | null } {
  try {
    const parsed: unknown = JSON.parse(body)
    const first = (Array.isArray(parsed) ? parsed[0] : parsed) as Record<string, unknown> | null
    if (first === null || typeof first !== 'object') return { code: null, message: null }
    const code = first.errorCode ?? first.error
    const message = first.message ?? first.error_description
    return {
      code: typeof code === 'string' ? code : null,
      message: typeof message === 'string' ? message : null,
    }
  } catch {
    return { code: null, message: null }
  }
}
