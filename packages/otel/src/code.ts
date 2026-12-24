// Code origin (OBSERVE.md section 11.1 and 11.2) and exception issues (sections 6 and 11.3) for
// Node: the stack capture, the span processor of the entry spans and the error records.
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  CONTEXT_FRAMES,
  FINGERPRINT_ATTRIBUTE,
  MASK,
  MAX_FRAMES,
  contextWindow,
  fingerprint,
  frameList,
  inApp,
  redact,
} from '@benchdog-ts/core'
import type { CodeFrame, FrameContext, IssueFrame, ObserveRules } from '@benchdog-ts/core'
import { ROOT_CONTEXT, SpanKind, diag, trace } from '@opentelemetry/api'
import type { Attributes, Context, Span as ApiSpan } from '@opentelemetry/api'
import { SeverityNumber } from '@opentelemetry/api-logs'
import type { Logger } from '@opentelemetry/api-logs'
import type { ReadableSpan, Span, SpanProcessor } from '@opentelemetry/sdk-trace-base'

/** The code origin settings of the started SDK. */
export interface CodeSettings {
  codeOrigin: boolean
  logCodeOrigin: 'warn' | 'all' | false
  contextLines: boolean
  projectRoot: string
  rules: ObserveRules
  /** The processor of the started SDK: it knows the entry span of each open span. */
  processor?: CodeOriginProcessor
}

const defaults = (): CodeSettings => ({
  codeOrigin: true,
  logCodeOrigin: 'warn',
  contextLines: true,
  projectRoot: process.cwd(),
  rules: {},
})

/** The settings of {@link startBenchdogOtel}. The defaults apply before the start. */
export const settings: CodeSettings = defaults()

/** Sets the settings back to the defaults, at the shutdown. */
export function resetSettings(): void {
  Object.assign(settings, defaults(), { processor: undefined })
}

/** The folder of this package: its frames are not the code origin. */
const SDK_DIR = dirname(fileURLToPath(import.meta.url)) + sep

/** One frame of a V8 stack. `path` is absolute, or a `node:` name. */
interface StackFrame {
  function?: string
  path: string
  line: number
  column: number
}

const FRAME = /^\s*at (?:async )?(?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/

/** The path of a `file:` URL. A URL that is no local path stays as it is. */
const pathOf = (file: string): string => {
  if (!file.startsWith('file://')) return file
  try {
    return fileURLToPath(file)
  } catch {
    return file
  }
}

const parseFrame = (line: string): StackFrame | null => {
  const m = FRAME.exec(line)
  if (!m) return null
  const name = m[1]?.replace(/ \[as [^\]]+\]$/, '')
  return {
    ...(name ? { function: name } : {}),
    path: pathOf(m[2]!),
    line: Number(m[3]),
    column: Number(m[4]),
  }
}

/** The path relative to the project root, with `/`, when the file is under the root. */
const projectPath = (path: string): string => {
  if (!isAbsolute(path)) return path
  const rel = relative(settings.projectRoot, path)
  return rel.startsWith('..') || isAbsolute(rel) ? path : rel.split(sep).join('/')
}

/** The deepest stack of a code origin capture. */
const CAPTURE_LIMIT = 30

/**
 * The code attributes of the first in-app frame of the current stack, under the frames of this
 * package (OBSERVE.md section 11.2), or `undefined` when no frame is in the app.
 */
export function callerOrigin(): Attributes | undefined {
  const limit = Error.stackTraceLimit
  Error.stackTraceLimit = CAPTURE_LIMIT
  const holder: { stack?: string } = {}
  Error.captureStackTrace(holder, callerOrigin)
  Error.stackTraceLimit = limit
  for (const line of (holder.stack ?? '').split('\n')) {
    const frame = parseFrame(line)
    if (!frame || frame.path.startsWith(SDK_DIR) || !inApp(frame.path)) continue
    return {
      ...(frame.function ? { 'code.function.name': frame.function } : {}),
      'code.file.path': projectPath(frame.path),
      'code.line.number': frame.line,
      'code.column.number': frame.column,
    }
  }
  return undefined
}

/** The context lines of a frame, each one redacted, or `null` when the file cannot be read. */
async function frameContext(
  path: string,
  line: number,
  files: Map<string, Promise<string[] | null>>,
): Promise<FrameContext | null> {
  if (!isAbsolute(path)) return null
  if (!files.has(path)) {
    files.set(
      path,
      readFile(path, 'utf8').then(
        text => text.split(/\r?\n/),
        () => null,
      ),
    )
  }
  const lines = await files.get(path)!
  const window = lines ? contextWindow(lines, line) : null
  if (!window) return null
  const clean = await Promise.all(
    window.lines.map(async text => {
      const out = await redact({ text }, settings.rules)
      return typeof out['text'] === 'string' ? out['text'] : MASK
    }),
  )
  return { ...window, lines: clean }
}

/**
 * The place in the stack where its frames start: after the message, because the message can hold
 * text of a user that looks like a frame. The result is -1 when the message is not in the header
 * of the stack. V8 makes the text of a stack one time, so a later change of the message is not in
 * it, and the header can still have the frames of the old message.
 *
 * shortcut: a message that the app cut at the end of a line, after the first read of the stack, is
 * still in the header. A frame in the cut text then stays a frame, because the text of a stack
 * cannot tell the two apart.
 */
const framesStart = (stack: string, message: string): number => {
  const text = `${stack}\n`
  // With no message, the header is only the name of the error. Some tools write `Error: `.
  if (!message) return /^.*: ./.test(text) ? -1 : 0
  if (text.startsWith(`${message}\n`)) return message.length
  const at = text.indexOf(`: ${message}\n`)
  return at < 0 || /^[ \t]*at /m.test(text.slice(0, at)) ? -1 : at + 2 + message.length
}

/**
 * The attributes of the error record of an exception (OBSERVE.md section 6 and 11.3): the
 * exception, the fingerprint and `benchdog.frames`.
 */
export async function issueAttributes(exception: Attributes): Promise<Attributes> {
  const type = String(exception['exception.type'] ?? 'Error')
  const message = String(exception['exception.message'] ?? '')
  const stack = String(exception['exception.stacktrace'] ?? '')
  const start = framesStart(stack, message)
  const parsed = stack
    .slice(Math.max(start, 0))
    .split('\n')
    .map(parseFrame)
    .filter((f): f is StackFrame => f !== null)
    .slice(0, MAX_FRAMES)
  const frames: IssueFrame[] = parsed.map(f => ({
    ...(f.function ? { function: f.function } : {}),
    file: projectPath(f.path),
    line: f.line,
    column: f.column,
    inApp: inApp(f.path),
  }))
  // A frame of an old message can name each file, so such a stack gets no context lines.
  const contextLines = settings.contextLines && start >= 0
  const files = new Map<string, Promise<string[] | null>>()
  let withContext = 0
  const coded: CodeFrame[] = await Promise.all(
    frames.map(async (frame, i) => {
      const { column: _column, ...rest } = frame
      const out: CodeFrame = { ...rest, inApp: frame.inApp === true, column: frame.column ?? null }
      if (contextLines && frame.inApp && withContext < CONTEXT_FRAMES) {
        withContext += 1
        out.context = await frameContext(parsed[i]!.path, parsed[i]!.line, files).catch(() => null)
      }
      return out
    }),
  )
  return {
    'exception.type': type,
    'exception.message': message,
    'exception.stacktrace': stack,
    [FINGERPRINT_ATTRIBUTE]: await fingerprint({ type, message, frames }),
    'benchdog.frames': JSON.stringify(frameList(coded)),
  }
}

/** An entry span: a server span with no local parent. */
const isEntry = (span: Span): boolean =>
  span.kind === SpanKind.SERVER && (!span.parentSpanContext || !!span.parentSpanContext.isRemote)

/** The most error records that the dedupe keeps in mind. */
const SEEN_LIMIT = 1000

/**
 * The span processor of the code origin. It puts the code origin on entry spans: a server span
 * with no local parent. It keeps the entry span of each open span, for `tracedRoute()` and
 * `serverTiming()`. At the end of a span, it writes an error record for each exception.
 */
export class CodeOriginProcessor implements SpanProcessor {
  /** The entry span of each span id under an open entry span. */
  private readonly entries = new Map<string, Span>()
  /** The span ids under each open entry span. A child can start after its parent ends. */
  private readonly members = new Map<Span, string[]>()
  private readonly pending = new Set<Promise<void>>()
  // shortcut: the dedupe forgets all keys at SEEN_LIMIT, upgrade to an LRU if duplicates show.
  private readonly seen = new Set<string>()

  constructor(private readonly logger: Logger) {}

  onStart(span: Span, _parentContext: Context): void {
    const id = span.spanContext().spanId
    const parent = span.parentSpanContext
    if (isEntry(span)) {
      this.entries.set(id, span)
      this.members.set(span, [id])
      // The http instrumentation starts its span in `Server#emit`, where no app frame is.
      const origin = settings.codeOrigin ? callerOrigin() : undefined
      if (origin) span.setAttributes(origin)
      return
    }
    const entry = parent && this.entries.get(parent.spanId)
    if (entry) {
      this.entries.set(id, entry)
      this.members.get(entry)?.push(id)
    }
  }

  onEnd(span: ReadableSpan): void {
    const ids = this.members.get(span as Span)
    if (ids) {
      for (const id of ids) this.entries.delete(id)
      this.members.delete(span as Span)
    }
    for (const event of span.events) {
      if (event.name !== 'exception' || !event.attributes) continue
      if (this.isNew(span, event.attributes)) this.writeIssue(span, event.attributes)
    }
  }

  /** `false` when a span of the same trace had the exception. */
  private isNew(span: ReadableSpan, exception: Attributes): boolean {
    const text = exception['exception.stacktrace'] ?? exception['exception.message']
    const key = `${span.spanContext().traceId}\n${String(text)}`
    if (this.seen.has(key)) return false
    if (this.seen.size >= SEEN_LIMIT) this.seen.clear()
    this.seen.add(key)
    return true
  }

  /** Writes the error record of an exception, in the context of its span. */
  private writeIssue(span: ReadableSpan, exception: Attributes): void {
    const done = issueAttributes(exception)
      .then(attributes =>
        this.logger.emit({
          severityNumber: SeverityNumber.ERROR,
          severityText: 'ERROR',
          body: `${String(attributes['exception.type'])}: ${String(attributes['exception.message'])}`,
          attributes,
          context: trace.setSpanContext(ROOT_CONTEXT, span.spanContext()),
        }),
      )
      // Telemetry must not stop the app: a rejection with no handler ends the process.
      .catch((error: unknown) => diag.error('Benchdog: no error record', error))
    this.pending.add(done)
    void done.finally(() => this.pending.delete(done))
  }

  /** The entry span of an open span, or `undefined`. */
  entryOf(span: ApiSpan): ApiSpan | undefined {
    return this.entries.get(span.spanContext().spanId)
  }

  async forceFlush(): Promise<void> {
    await Promise.allSettled([...this.pending])
  }

  async shutdown(): Promise<void> {
    await this.forceFlush()
    this.entries.clear()
    this.members.clear()
    this.seen.clear()
  }
}

/** The entry span of the active span, else the active span. */
export function entrySpan(): ApiSpan | undefined {
  const active = trace.getActiveSpan()
  return active && (settings.processor?.entryOf(active) ?? active)
}
