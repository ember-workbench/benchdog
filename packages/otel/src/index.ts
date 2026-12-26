import type { ServerResponse } from 'node:http'

import { COMMIT, httpsRemote, releaseCode } from '@benchdog-ts/core'
import type { ObserveRules } from '@benchdog-ts/core'
import {
  SpanKind,
  SpanStatusCode,
  context,
  isSpanContextValid,
  propagation,
  trace,
} from '@opentelemetry/api'
import type { Attributes, Link, Span, Tracer } from '@opentelemetry/api'
import { logs } from '@opentelemetry/api-logs'
import type { Logger } from '@opentelemetry/api-logs'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { resourceFromAttributes } from '@opentelemetry/resources'
import {
  BatchLogRecordProcessor,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs'
import type { LogRecordExporter } from '@opentelemetry/sdk-logs'
import {
  BasicTracerProvider,
  BatchSpanProcessor,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base'
import type { SpanExporter } from '@opentelemetry/sdk-trace-base'

import { CodeOriginProcessor, callerOrigin, entrySpan, resetSettings, settings } from './code.js'

/** Options for {@link startBenchdogOtel}. */
export interface BenchdogOtelOptions {
  /** `service.name`. */
  service: string
  /** `deployment.environment.name`: the Benchdog environment. */
  environment: string
  /** `service.version`. */
  release?: string
  /** The OTLP/HTTP base URL of the Collector. Default `http://localhost:4318`. */
  endpoint?: string
  /** The Observe rules: the exporters redact the attributes and the log bodies (OBSERVE.md 4). */
  rules?: ObserveRules
  /** In place of the OTLP span exporter, for example an in-memory exporter in tests. */
  spanExporter?: SpanExporter
  /** In place of the OTLP log exporter. */
  logExporter?: LogRecordExporter
  /** Export in batches (default). `false` exports each record at once, for tests. */
  batch?: boolean
  /**
   * Put the code origin (`code.function.name`, `code.file.path`, `code.line.number`,
   * `code.column.number`) on entry spans, job spans and `traced()` spans. Default `true`.
   */
  codeOrigin?: boolean
  /**
   * The pino levels that get the code origin of the caller from {@link benchdogPinoMixin}:
   * `'warn'` and above (default), `'all'`, or `false` for none.
   */
  logCodeOrigin?: 'warn' | 'all' | false
  /** Send 5 redacted context lines of the first 5 in-app frames of an exception. Default `true`. */
  contextLines?: boolean
  /** `vcs.repository.url.full`. Default: from the environment (`releaseCode` of the core). */
  repositoryUrl?: string
  /** `vcs.ref.head.revision`. Default: from the environment (`releaseCode` of the core). */
  commit?: string
  /** The root of the code paths in `code.file.path` and the frames. Default `process.cwd()`. */
  projectRoot?: string
}

/** The result of {@link startBenchdogOtel}. */
export interface BenchdogOtel {
  tracer: Tracer
  logger: Logger
  /** Exports what is not exported yet. */
  flush(): Promise<void>
  /** Flushes, and removes the global providers. */
  shutdown(): Promise<void>
}

import { RedactingLogExporter, RedactingSpanExporter } from './redacting.js'

export { RedactingLogExporter, RedactingSpanExporter }
export { traceModelCall } from './model.js'
export type { ModelCall, ModelCallOptions, ModelResult } from './model.js'

/** The headers of the trace context, for the CORS allow-headers of the API. */
export const TRACE_HEADERS = ['traceparent', 'tracestate', 'baggage'] as const

/** Adds {@link TRACE_HEADERS} to a CORS allow-headers list. */
export function corsAllowHeaders(existing: string[]): string[] {
  const lower = existing.map(h => h.toLowerCase())
  return [...existing, ...TRACE_HEADERS.filter(h => !lower.includes(h))]
}

/**
 * Starts OpenTelemetry for a Node app, the Benchdog way: the global tracer and logger providers
 * with the Benchdog resource, OTLP/HTTP export with redaction, the W3C trace context and the
 * async context. Add the contrib instrumentations of your host (http, Express, Fastify, ...)
 * with `registerInstrumentations` after this call.
 */
export function startBenchdogOtel(options: BenchdogOtelOptions): BenchdogOtel {
  const resource = buildResource(options)
  const { spanExporter, logExporter } = exportersOf(options)
  const batch = options.batch ?? true
  const loggerProvider = new LoggerProvider({
    resource,
    processors: [
      batch ? new BatchLogRecordProcessor(logExporter) : new SimpleLogRecordProcessor(logExporter),
    ],
  })
  const codeProcessor = new CodeOriginProcessor(loggerProvider.getLogger('benchdog'))
  Object.assign(settings, settingsOf(options, codeProcessor))
  const tracerProvider = new BasicTracerProvider({
    resource,
    spanProcessors: [
      codeProcessor,
      batch ? new BatchSpanProcessor(spanExporter) : new SimpleSpanProcessor(spanExporter),
    ],
  })
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
  propagation.setGlobalPropagator(new W3CTraceContextPropagator())
  trace.setGlobalTracerProvider(tracerProvider)
  logs.setGlobalLoggerProvider(loggerProvider)
  return handleOf(tracerProvider, loggerProvider)
}

/** The exporters of the options, else the OTLP exporters, with the redaction. */
function exportersOf(options: BenchdogOtelOptions) {
  const endpoint = (options.endpoint ?? 'http://localhost:4318').replace(/\/$/, '')
  const rules = options.rules ?? {}
  return {
    spanExporter: new RedactingSpanExporter(
      options.spanExporter ?? new OTLPTraceExporter({ url: `${endpoint}/v1/traces` }),
      rules,
    ),
    logExporter: new RedactingLogExporter(
      options.logExporter ?? new OTLPLogExporter({ url: `${endpoint}/v1/logs` }),
      rules,
    ),
  }
}

/** The Benchdog resource: the service, the environment, the release and the code release. */
function buildResource(options: BenchdogOtelOptions) {
  const fromEnv = releaseCode(process.env)
  const repositoryUrl = options.repositoryUrl
    ? httpsRemote(options.repositoryUrl)
    : fromEnv.repositoryUrl
  const commit = options.commit ?? fromEnv.commit
  return resourceFromAttributes({
    'service.name': options.service,
    'deployment.environment.name': options.environment,
    ...(options.release ? { 'service.version': options.release } : {}),
    ...(repositoryUrl ? { 'vcs.repository.url.full': repositoryUrl } : {}),
    ...(commit && COMMIT.test(commit) ? { 'vcs.ref.head.revision': commit.toLowerCase() } : {}),
  })
}

/** The settings of the code origin, with the defaults of the options. */
function settingsOf(options: BenchdogOtelOptions, processor: CodeOriginProcessor) {
  return {
    codeOrigin: options.codeOrigin ?? true,
    logCodeOrigin: options.logCodeOrigin ?? 'warn',
    contextLines: options.contextLines ?? true,
    projectRoot: options.projectRoot ?? process.cwd(),
    rules: options.rules ?? {},
    processor,
  }
}

/** The result of {@link startBenchdogOtel}: the tracer, the logger, `flush` and `shutdown`. */
function handleOf(
  tracerProvider: BasicTracerProvider,
  loggerProvider: LoggerProvider,
): BenchdogOtel {
  const flush = async () => {
    try {
      await tracerProvider.forceFlush()
    } finally {
      await loggerProvider.forceFlush()
    }
    // A redacting exporter exports after a microtask or two.
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  return {
    tracer: trace.getTracer('benchdog'),
    logger: logs.getLogger('benchdog'),
    flush,
    async shutdown() {
      // The globals go also when the Collector does not answer: a later start needs them.
      try {
        await flush()
        await tracerProvider.shutdown()
        await loggerProvider.shutdown()
      } finally {
        trace.disable()
        logs.disable()
        propagation.disable()
        context.disable()
        resetSettings()
      }
    },
  }
}

/**
 * Adds a flag check to the active span: `feature_flag.<key>` is the variation. Give it to
 * `createBenchdog({ onEvaluation: flagChecked })`.
 */
export function flagChecked(key: string, variation: string | null): void {
  trace.getActiveSpan()?.setAttribute(`feature_flag.${key}`, variation ?? '')
}

/** The ids of the active span for a log line: a pino `mixin`, or the fields of any logger. */
export function traceFields(): { trace_id?: string; span_id?: string } {
  const span = trace.getActiveSpan()?.spanContext()
  return span ? { trace_id: span.traceId, span_id: span.spanId } : {}
}

/** The pino level of `warn`. */
const PINO_WARN = 40

/** `true` when a log line of this level gets the code origin. */
const logsOrigin = (level: number): boolean => {
  const mode = settings.logCodeOrigin
  return !(mode === false || (mode === 'warn' && level < PINO_WARN))
}

/**
 * A pino `mixin`: the ids of the active span ({@link traceFields}), and the code origin of the
 * caller at warn and above (`logCodeOrigin` of {@link startBenchdogOtel}).
 */
export function benchdogPinoMixin(): (
  mergeObject: object,
  level: number,
) => Record<string, string | number> {
  return (_mergeObject, level) => {
    const fields: Record<string, string | number> = traceFields()
    if (!logsOrigin(level)) return fields
    const origin = callerOrigin() ?? {}
    for (const [key, value] of Object.entries(origin)) {
      if (typeof value === 'string' || typeof value === 'number') fields[key] = value
    }
    return fields
  }
}

/** Puts an exception on a span: the exception event and the error status. */
const fail = (span: Span | undefined, error: unknown) => {
  span?.recordException(error as Error)
  span?.setStatus({ code: SpanStatusCode.ERROR })
}

/**
 * Runs `fn` in an internal span with the name `name`. With `codeOrigin`, the span has the file and
 * line of the `traced()` call. An error ends the span with the error status, writes an error
 * record (an issue), and is thrown again.
 */
export function traced<R>(name: string, fn: (span: Span) => R | Promise<R>): Promise<R> {
  const origin = settings.codeOrigin ? callerOrigin() : undefined
  return trace
    .getTracer('benchdog')
    .startActiveSpan(name, { attributes: origin ?? {} }, async span => {
      try {
        return await fn(span)
      } catch (error) {
        fail(span, error)
        throw error
      } finally {
        span.end()
      }
    })
}

/**
 * Wraps a route handler of Express, Fastify or Hono. With `codeOrigin`, the entry span of the
 * request gets the file and line of the `tracedRoute()` call and the name of the handler. An error
 * of the handler goes on the entry span as an exception (an issue), and is thrown again.
 */
export function tracedRoute<A extends unknown[], R>(handler: (...args: A) => R): (...args: A) => R {
  // shortcut: the origin is the line of the tracedRoute() call, not of the handler body. Upgrade
  // when V8 gives the location of a function with no inspector session.
  const captured = callerOrigin()
  const origin: Attributes | undefined = captured && {
    ...captured,
    'code.function.name': handler.name,
  }
  if (origin && !handler.name) delete origin['code.function.name']
  return function (this: unknown, ...args: A): R {
    const entry = entrySpan()
    if (origin && settings.codeOrigin) entry?.setAttributes(origin)
    try {
      const result = handler.apply(this, args)
      if (result instanceof Promise) {
        return result.catch((error: unknown) => {
          fail(entry, error)
          throw error
        }) as R
      }
      return result
    } catch (error) {
      fail(entry, error)
      throw error
    }
  }
}

/**
 * The `Server-Timing` value of the entry span of the request (`traceparent;desc="00-…-01"`), so
 * the RUM core links the page load to the trace of the document. `undefined` with no span.
 */
export function serverTimingValue(): string | undefined {
  const span = entrySpan()?.spanContext()
  if (!span || !isSpanContextValid(span)) return undefined
  const flags = span.traceFlags.toString(16).padStart(2, '0')
  return `traceparent;desc="00-${span.traceId}-${span.spanId}-${flags}"`
}

const isHtml = (type: unknown) => /^text\/html\b/i.test(String(type ?? ''))

/** The content type in the headers argument of `writeHead`. */
const typeIn = (args: unknown[]): unknown => {
  const headers = args.find(
    (a): a is Record<string, unknown> => typeof a === 'object' && a !== null && !Array.isArray(a),
  )
  const key = headers && Object.keys(headers).find(k => k.toLowerCase() === 'content-type')
  return key && headers[key]
}

/**
 * A `(req, res, next)` middleware for Express and Connect. It adds `Server-Timing` with
 * {@link serverTimingValue} to each HTML response (`text/html`). Fastify:
 * `fastify.addHook('onRequest', (req, reply, done) => mw(req.raw, reply.raw, done))`. It does not
 * set `Timing-Allow-Origin`: a page on another origin than its server needs that header.
 */
export function serverTiming(): (
  req: unknown,
  res: ServerResponse,
  next: (error?: unknown) => void,
) => void {
  return (_req, res, next) => {
    const value = serverTimingValue()
    if (value) {
      const writeHead = res.writeHead as (...args: unknown[]) => ServerResponse
      res.writeHead = function (this: ServerResponse, ...args: unknown[]) {
        if (isHtml(res.getHeader('content-type') ?? typeIn(args))) {
          res.appendHeader('Server-Timing', value)
        }
        return writeHead.apply(this, args)
      } as ServerResponse['writeHead']
    }
    next()
  }
}

/**
 * Adds the header. The headers of a `fetch()` response cannot change, so it gets a copy. The `res`
 * setter of Hono puts the headers of the old response on the new one, so the header comes last.
 */
const appendServerTiming = (c: { res: Response }, value: string): void => {
  try {
    c.res.headers.append('Server-Timing', value)
  } catch {
    c.res = new Response(c.res.body, c.res)
    c.res.headers.append('Server-Timing', value)
  }
}

/** The Hono form of {@link serverTiming}: `app.use(honoServerTiming())`. */
export function honoServerTiming(): (
  c: { res: Response },
  next: () => Promise<void>,
) => Promise<void> {
  return async (c, next) => {
    const value = serverTimingValue()
    await next()
    if (value && isHtml(c.res.headers.get('content-type'))) {
      appendServerTiming(c, value)
    }
  }
}

/** Runs `fn` in the trace context of incoming request headers (`traceparent`, `tracestate`). */
export function withIncomingContext<T>(
  headers: Record<string, string | string[] | undefined>,
  fn: () => T,
): T {
  const carrier = Object.fromEntries(
    Object.entries(headers).flatMap(([k, v]) =>
      v === undefined ? [] : [[k.toLowerCase(), Array.isArray(v) ? v.join(',') : v]],
    ),
  )
  return context.with(propagation.extract(context.active(), carrier), fn)
}

/** The key of the trace context in the payload of a job. */
export const JOB_CONTEXT_KEY = '_benchdogTrace'

/**
 * Enqueues a job in a producer span. The payload carries the trace context, so the worker span
 * is in the same trace. Works with any queue (BullMQ: `data => queue.add(name, data)`).
 */
export async function enqueueJob<T extends Record<string, unknown>, R>(
  name: string,
  data: T,
  enqueue: (data: T & { [JOB_CONTEXT_KEY]: Record<string, string> }) => R | Promise<R>,
): Promise<R> {
  return trace
    .getTracer('benchdog')
    .startActiveSpan(
      `send ${name}`,
      { kind: SpanKind.PRODUCER, attributes: { 'messaging.operation.type': 'send' } },
      async span => {
        try {
          const carrier: Record<string, string> = {}
          propagation.inject(context.active(), carrier)
          return await enqueue({ ...data, [JOB_CONTEXT_KEY]: carrier })
        } finally {
          span.end()
        }
      },
    )
}

/**
 * Runs a job in a consumer span: a child of the producer span of the payload, with a link to it.
 * An error ends the span with the error status, and is thrown again.
 */
export async function runJob<R>(
  name: string,
  data: Record<string, unknown>,
  fn: () => R | Promise<R>,
): Promise<R> {
  const carrier = (data[JOB_CONTEXT_KEY] ?? {}) as Record<string, string>
  const parent = propagation.extract(context.active(), carrier)
  const producer = trace.getSpanContext(parent)
  const links: Link[] = producer ? [{ context: producer }] : []
  const origin = settings.codeOrigin ? callerOrigin() : undefined
  return context.with(parent, () =>
    trace.getTracer('benchdog').startActiveSpan(
      `process ${name}`,
      {
        kind: SpanKind.CONSUMER,
        links,
        attributes: { 'messaging.operation.type': 'process', ...origin },
      },
      async span => {
        try {
          return await fn()
        } catch (error) {
          fail(span, error)
          throw error
        } finally {
          span.end()
        }
      },
    ),
  )
}
