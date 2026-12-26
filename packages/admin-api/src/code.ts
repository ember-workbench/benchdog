// The code links of the admin API (the code links PRD): the Code page query, the code metadata of
// a release, the frames of an error record and the code origin of a browser span.
import {
  COMMIT,
  FRAMES_ATTRIBUTE,
  codeOrigin,
  httpsRemote,
  inApp,
  readFrames,
  sourcePath,
} from '@benchdog-ts/core'
import type {
  CodeFrame,
  CodeQuery,
  PathMap,
  ReleaseCodeRecord,
  SpanRecord,
} from '@benchdog-ts/core'

import { positionMapper, stackFrames } from './sourcemaps.js'
import type { CodeContext, StackMap } from './sourcemaps.js'

/** The code metadata of a release in a response: no `release`, `service` or `updatedAt`. */
export interface ReleaseCodeInfo {
  repositoryUrl?: string
  commit?: string
  pathMaps: PathMap[]
}

/** The most spans that `GET /observe/traces/:id` gives (NFR-1 of the code links PRD). */
export const MAX_TRACE_SPANS = 20_000

/** The days of the range of `GET /observe/code`, and the default. */
const CODE_DAYS = [1, 7, 14]
const DEFAULT_CODE_DAYS = 7

/** The range of `GET /observe/code`: the one of the query, else the last days. */
const codeRange = (
  url: URL,
  readRange: (url: URL) => { from: string; to: string },
): { from: string; to: string } | { problem: string } => {
  const p = url.searchParams
  if (p.has('from') || p.has('to')) return readRange(url)
  const days = Number(p.get('days') ?? DEFAULT_CODE_DAYS)
  if (!CODE_DAYS.includes(days)) return { problem: '"days" must be 1, 7 or 14' }
  const to = Date.now()
  return {
    from: new Date(to - days * 86_400_000).toISOString(),
    to: new Date(to + 1).toISOString(),
  }
}

/** The line of `GET /observe/code`, or the problem with it. `file` is the file of the query. */
const codeLine = (p: URLSearchParams, file: string | undefined): number | { problem: string } => {
  const line = Number(p.get('line'))
  if (!/^\d+$/.test(p.get('line') ?? '') || !Number.isSafeInteger(line) || line < 1)
    return { problem: '"line" must be a whole number of 1 or more' }
  return file === undefined ? { problem: '"line" needs "file"' } : line
}

/** The query of `GET /observe/code`, or the problem with it. */
export function readCodeQuery(
  url: URL,
  readRange: (url: URL) => { from: string; to: string },
): { query: CodeQuery; line?: number } | { problem: string } {
  const p = url.searchParams
  const range = codeRange(url, readRange)
  if ('problem' in range) return range
  const query: CodeQuery = { ...range }
  for (const name of ['file', 'release', 'service'] as const) {
    const value = p.get(name)?.trim()
    if (value) query[name] = value
  }
  if (!p.has('line')) return { query }
  const line = codeLine(p, query.file)
  return typeof line === 'number' ? { query, line } : line
}

/** The repository URL that the resource of a span or record gives, or `undefined`. */
const resourceUrl = (resource: Record<string, string>): string | undefined => {
  const url = resource['vcs.repository.url.full']
  return (url ? httpsRemote(url) : null) ?? undefined
}

/** The commit that the resource gives, in lower case, or `undefined`. */
const resourceCommit = (resource: Record<string, string>): string | undefined => {
  const commit = resource['vcs.ref.head.revision']
  return commit && COMMIT.test(commit) ? commit.toLowerCase() : undefined
}

/**
 * The code metadata of a service in a release: the stored record, and else the `vcs.*` resource
 * attributes of its spans or records (OBSERVE.md section 11.1). A stored value wins. `null` when
 * neither gives a value.
 */
export function releaseCodeInfo(
  stored: ReleaseCodeRecord | undefined,
  resource: Record<string, string>,
): ReleaseCodeInfo | null {
  const repositoryUrl = stored?.repositoryUrl ?? resourceUrl(resource)
  const sha = stored?.commit ?? resourceCommit(resource)
  if (!stored && !repositoryUrl && !sha) return null
  return {
    ...(repositoryUrl ? { repositoryUrl } : {}),
    ...(sha ? { commit: sha } : {}),
    pathMaps: stored?.pathMaps ?? [],
  }
}

/**
 * The frames of an error record: its `benchdog.frames`, else the frames of its stack with the
 * source maps applied (`mapped`). The frame of `code` (the first mapped frame with source
 * content) gets its 5 context lines.
 */
export function recordFrames(
  attributes: Record<string, string>,
  mapped: string,
  code: CodeContext | null,
): CodeFrame[] {
  const stored = readFrames(attributes[FRAMES_ATTRIBUTE])
  if (stored.length) return stored
  let withContext = false
  return stackFrames(mapped).map(frame => {
    const file = sourcePath(frame.file)
    const out: CodeFrame = {
      ...(frame.function ? { function: frame.function } : {}),
      file,
      line: frame.line,
      column: frame.column,
      inApp: inApp(file),
    }
    if (code && !withContext && file === sourcePath(code.file) && frame.line === code.hit) {
      out.context = { start: code.start, hit: code.hit, lines: code.lines }
      withContext = true
    }
    return out
  })
}

/**
 * The span with its code origin mapped by the source maps of its release, when the code file is
 * the URL of a minified file. The attributes get the original file, line, column and function.
 */
export function mapSpanOrigin(
  span: SpanRecord,
  mapper: ReturnType<typeof positionMapper> | null,
): SpanRecord {
  const code = codeOrigin(span.attributes)
  if (!mapper || !code?.line || !/^https?:\/\//i.test(code.file)) return span
  const at = mapper(code.file, code.line, code.column ?? 1)
  if (!at) return span
  return {
    ...span,
    attributes: {
      ...span.attributes,
      'code.file.path': sourcePath(at.source),
      'code.line.number': String(at.line),
      'code.column.number': String(at.column),
      ...(at.name ? { 'code.function.name': at.name } : {}),
    },
  }
}

/** A mapper for the source maps, or `null` with no map. */
export const mapperOf = (maps: StackMap[]) => (maps.length ? positionMapper(maps) : null)
