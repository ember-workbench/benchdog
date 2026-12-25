import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api'
import type { Attributes, Span } from '@opentelemetry/api'

/** A call to a model, as the OTel GenAI conventions name it. */
export interface ModelCall {
  /** `gen_ai.provider.name`: `openai`, `anthropic`, `aws.bedrock`, ... */
  provider: string
  /** `gen_ai.request.model`. */
  model: string
  /** `gen_ai.operation.name`. Default `chat`. */
  operation?: string
  /** The input messages. They go in the span only with `captureContent`. */
  input?: unknown
}

/** What a model call gave. */
export interface ModelResult {
  responseModel?: string
  inputTokens?: number
  outputTokens?: number
  finishReasons?: string[]
  /** The output messages. They go in the span only with `captureContent`. */
  output?: unknown
}

/** Options for {@link traceModelCall}. */
export interface ModelCallOptions {
  /**
   * Keep the messages in `gen_ai.input.messages` and `gen_ai.output.messages` (JSON). The
   * exporter redacts them with the Observe rules. Default `false`: prompts can hold personal data.
   */
  captureContent?: boolean
  /** The USD price of 1M input and of 1M output tokens, by model. Gives `benchdog.gen_ai.cost_usd`. */
  prices?: Record<string, { input: number; output: number }>
}

/** The attributes of a model call that are known before the call. */
const requestAttributes = (call: ModelCall): Attributes => ({
  'gen_ai.operation.name': call.operation ?? 'chat',
  'gen_ai.provider.name': call.provider,
  'gen_ai.request.model': call.model,
})

/** The USD cost of a result, in the unit of `benchdog.gen_ai.cost_usd`. */
const costOf = (r: ModelResult, price: { input: number; output: number }): number =>
  Math.round(((r.inputTokens ?? 0) * price.input + (r.outputTokens ?? 0) * price.output) * 1e3) /
  1e9

const tokenAttributes = (r: ModelResult): Attributes => ({
  ...(r.inputTokens === undefined ? {} : { 'gen_ai.usage.input_tokens': r.inputTokens }),
  ...(r.outputTokens === undefined ? {} : { 'gen_ai.usage.output_tokens': r.outputTokens }),
})

/** The attributes of a result: the response, the tokens, the finish reasons and the cost. */
const usageAttributes = (
  call: ModelCall,
  r: ModelResult,
  options: ModelCallOptions,
): Attributes => {
  const model = r.responseModel ?? call.model
  const price = options.prices?.[model] ?? options.prices?.[call.model]
  return {
    ...(r.responseModel ? { 'gen_ai.response.model': r.responseModel } : {}),
    ...tokenAttributes(r),
    ...(r.finishReasons ? { 'gen_ai.response.finish_reasons': r.finishReasons } : {}),
    ...(price ? { 'benchdog.gen_ai.cost_usd': costOf(r, price) } : {}),
  }
}

/** A value as JSON. A value with no JSON gives no attribute: the model call was correct. */
const jsonAttribute = (key: string, value: unknown): Attributes => {
  if (value === undefined) return {}
  try {
    return { [key]: JSON.stringify(value) }
  } catch {
    return {}
  }
}

/** The messages of a call and of its result, with `captureContent` only. */
const contentAttributes = (
  call: ModelCall,
  r: ModelResult,
  options: ModelCallOptions,
): Attributes =>
  options.captureContent
    ? {
        ...jsonAttribute('gen_ai.input.messages', call.input),
        ...jsonAttribute('gen_ai.output.messages', r.output),
      }
    : {}

/** Puts the error on a model span. */
const failModel = (span: Span, error: unknown): void => {
  span.setAttribute('error.type', (error as Error | undefined)?.name ?? 'Error')
  span.recordException(error as Error)
  span.setStatus({ code: SpanStatusCode.ERROR })
}

/**
 * Runs a model call in a client span with the OTel GenAI conventions: the provider, the model,
 * the tokens, the finish reasons and the cost. Marquetry and other model clients call this.
 * `describe` reads the result. An error ends the span with the error status, and is thrown again.
 */
export async function traceModelCall<R>(
  call: ModelCall,
  fn: () => R | Promise<R>,
  describe: (result: R) => ModelResult,
  options: ModelCallOptions = {},
): Promise<R> {
  const operation = call.operation ?? 'chat'
  return trace
    .getTracer('benchdog')
    .startActiveSpan(
      `${operation} ${call.model}`,
      { kind: SpanKind.CLIENT, attributes: requestAttributes(call) },
      async span => {
        try {
          const result = await fn()
          const r = describe(result)
          span.setAttributes({
            ...usageAttributes(call, r, options),
            ...contentAttributes(call, r, options),
          })
          return result
        } catch (error) {
          failModel(span, error)
          throw error
        } finally {
          span.end()
        }
      },
    )
}
