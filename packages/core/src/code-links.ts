import { own } from './own.js'

// Code origin and code links (OBSERVE.md section 11). Pure functions: the SDKs, the admin API and
// the dashboard use them, and the Ruby and Python cores pass the same vectors (code.json).

/** The code origin of a span or a log record (section 11.1). */
export interface CodeOrigin {
  function?: string
  file: string
  line?: number
  column?: number
}

/** The context lines of a frame (section 11.3): `lines[0]` is line `start`. */
export interface FrameContext {
  start: number
  hit: number
  lines: string[]
}

/** One frame of `benchdog.frames`, innermost first (section 11.3). */
export interface CodeFrame {
  function?: string
  file?: string
  module?: string
  line?: number
  column?: number | null
  inApp: boolean
  context?: FrameContext | null
}

/** A rule that changes a path in telemetry into a path in the repository (section 11.4). */
export interface PathMap {
  from: string
  to: string
}

/** The kind of a code host: it decides the form of a line link (section 11.5). */
export type CodeHostKind = 'github' | 'gitlab' | 'bitbucket'

/** The repository and the commit of a release (section 11.5). */
export interface ReleaseCode {
  repositoryUrl?: string
  commit?: string
}

/** The most frames in `benchdog.frames`. */
export const MAX_FRAMES = 50
/** The in-app frames that keep their context lines. */
export const CONTEXT_FRAMES = 5
/** The most characters of one context line. */
export const CONTEXT_LINE_CHARS = 200

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined

const whole = (value: unknown): number | undefined => {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value)
        ? Number(value)
        : NaN
  return Number.isInteger(n) && n >= 1 ? n : undefined
}

/** The code origin of the attributes, with the old names as a fallback, or `null` with no file. */
export function codeOrigin(attributes: Record<string, unknown>): CodeOrigin | null {
  const pick = (name: string, old: string) => attributes[name] ?? attributes[old]
  const file = text(pick('code.file.path', 'code.filepath'))
  if (!file) return null
  const fn = text(pick('code.function.name', 'code.function'))
  const line = whole(pick('code.line.number', 'code.lineno'))
  const column = whole(pick('code.column.number', 'code.column'))
  return {
    ...(fn ? { function: fn } : {}),
    file,
    ...(line ? { line } : {}),
    ...(column ? { column } : {}),
  }
}

/** The log attribute with the frame list of an exception record (section 11.3). */
export const FRAMES_ATTRIBUTE = 'benchdog.frames'

const isContext = (value: unknown): value is FrameContext => {
  if (typeof value !== 'object' || value === null) return false
  const { start, hit, lines } = value as Record<string, unknown>
  return (
    whole(start) !== undefined &&
    whole(hit) !== undefined &&
    Array.isArray(lines) &&
    lines.every(line => typeof line === 'string')
  )
}

const contextOf = (value: unknown): { context?: FrameContext } =>
  isContext(value) ? { context: { start: value.start, hit: value.hit, lines: value.lines } } : {}

/** The field `key`, or no field when the value is empty, 0 or not there. */
const given = <K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } =>
  value ? ({ [key]: value } as { [P in K]?: V }) : {}

/** One frame of a `benchdog.frames` list. */
function frameOf(item: Record<string, unknown>): CodeFrame {
  const file = text(item.file)
  return {
    ...given('function', text(item.function)),
    ...given('file', file),
    ...given('module', text(item.module)),
    ...given('line', whole(item.line)),
    ...given('column', whole(item.column)),
    inApp: typeof item.inApp === 'boolean' ? item.inApp : inApp(file ?? ''),
    ...contextOf(item.context),
  }
}

/**
 * The frames of a `benchdog.frames` value (section 11.3), or `[]` when it is not a JSON list.
 * A value of the wrong type is dropped. A frame with no `inApp` gets `inApp(file)`.
 */
export function readFrames(value: string | undefined): CodeFrame[] {
  let list: unknown
  try {
    list = JSON.parse(value ?? '')
  } catch {
    return []
  }
  if (!Array.isArray(list)) return []
  return list
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .map(frameOf)
}

/**
 * The code of a stored span or log record: its code origin (section 11.1), else the first in-app
 * frame with a file of its `benchdog.frames`. The stores index this (schema 007), so the Code page
 * finds an exception record of an SDK that sets no `code.*` attributes on it.
 */
export function recordCode(attributes: Record<string, unknown>): CodeOrigin | null {
  const origin = codeOrigin(attributes)
  if (origin) return origin
  const value = attributes[FRAMES_ATTRIBUTE]
  const frame = readFrames(typeof value === 'string' ? value : undefined).find(
    f => f.inApp && f.file,
  )
  if (!frame?.file) return null
  return {
    ...(frame.function ? { function: frame.function } : {}),
    file: frame.file,
    ...(frame.line ? { line: frame.line } : {}),
  }
}

const LIBRARY_PARTS = [
  'node_modules/',
  'site-packages/',
  'dist-packages/',
  'gems/',
  'vendor/bundle/',
  'lib/ruby/',
  'lib/python3',
]

/** `false` for a file in a library (section 11.2). */
export function inApp(file: string): boolean {
  if (!file || file.startsWith('node:') || file.startsWith('internal/') || file.startsWith('<'))
    return false
  return !LIBRARY_PARTS.some(part => file.includes(`/${part}`) || file.startsWith(part))
}

/** The frame list of `benchdog.frames` (section 11.3). */
export function frameList(frames: readonly CodeFrame[]): CodeFrame[] {
  let withContext = 0
  return frames.slice(0, MAX_FRAMES).map(frame => {
    const { column, context, ...rest } = frame
    const out: CodeFrame = { ...rest }
    if (column !== undefined && column !== null) out.column = column
    if (context && frame.inApp && withContext < CONTEXT_FRAMES) {
      out.context = context
      withContext += 1
    }
    return out
  })
}

/** 3 lines before line `hit`, the line and 1 line after, from the lines of a file (section 11.3). */
export function contextWindow(lines: readonly string[], hit: number): FrameContext | null {
  if (!Number.isInteger(hit) || hit < 1 || hit > lines.length) return null
  const start = Math.max(1, hit - 3)
  const end = Math.min(lines.length, hit + 1)
  return { start, hit, lines: lines.slice(start - 1, end).map(l => l.slice(0, CONTEXT_LINE_CHARS)) }
}

/** The normal form of the path of a browser source (section 11.4). */
export function sourcePath(file: string): string {
  return file
    .replace(/\?.*$/s, '')
    .replace(/^webpack:\/\/[^/]*\//, '')
    .replace(/^(\.\/)+/, '')
}

/** The path in the repository: the first path map that matches, then no `/` at the start. */
export function mapPath(file: string, pathMaps: readonly PathMap[]): string {
  const map = pathMaps.find(m => m.from !== '' && file.startsWith(m.from))
  const mapped = map ? map.to + file.slice(map.from.length) : file
  return mapped.replace(/^\/+/, '')
}

const HOSTS: Record<string, CodeHostKind> = {
  'github.com': 'github',
  'gitlab.com': 'gitlab',
  'bitbucket.org': 'bitbucket',
}

/** A commit of 7 to 40 hex digits. */
export const COMMIT = /^[0-9a-fA-F]{7,40}$/

/** The base URL and the kind of an allowed https repository URL, or `null` (section 11.5). */
export function codeHost(
  repositoryUrl: string,
  hosts: Readonly<Record<string, CodeHostKind>> = {},
): { base: string; kind: CodeHostKind } | null {
  let url: URL
  try {
    url = new URL(repositoryUrl)
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  const host = url.host.toLowerCase()
  const kind = own(HOSTS, host) ?? own(hosts, host)
  if (!kind) return null
  const path = url.pathname
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .replace(/\/+$/, '')
  return { base: `https://${host}${path}`, kind }
}

/** The path of a file for a URL, or `null` when it is empty or goes up a folder. */
function encodedPath(path: string): string | null {
  const parts = path.split('/')
  if (path === '' || parts.includes('..')) return null
  return parts.map(encodeURIComponent).join('/')
}

/** The URL of a line. `file` is the commit, then the path of the file. */
function lineUrl(host: { base: string; kind: CodeHostKind }, file: string, line: number): string {
  switch (host.kind) {
    case 'github':
      return `${host.base}/blob/${file}#L${line}`
    case 'gitlab':
      return `${host.base}/-/blob/${file}#L${line}`
    case 'bitbucket':
      return `${host.base}/src/${file}#lines-${line}`
  }
}

/** The link to a line of a file at a commit on the repository host, or `null` (section 11.5). */
// skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
export function hostLink(
  repositoryUrl: string,
  commit: string,
  path: string,
  line: number,
  hosts: Readonly<Record<string, CodeHostKind>> = {},
): string | null {
  const host = codeHost(repositoryUrl, hosts)
  if (!host || !COMMIT.test(commit)) return null
  const encoded = encodedPath(path)
  return encoded === null ? null : lineUrl(host, `${commit.toLowerCase()}/${encoded}`, line)
}

/** The https URL of a git remote, or `null` (section 11.5). */
export function httpsRemote(remote: string): string | null {
  const trim = (url: string) =>
    url
      .replace(/\/+$/, '')
      .replace(/\.git$/, '')
      .replace(/\/+$/, '')
  const scp = /^[\w.-]+@([\w.-]+):(.+)$/.exec(remote)
  if (scp) return trim(`https://${scp[1]}/${scp[2]}`)
  const ssh = /^ssh:\/\/[\w.-]+@([\w.-]+(?::\d+)?)\/(.+)$/.exec(remote)
  if (ssh) return trim(`https://${ssh[1]!.replace(/:\d+$/, '')}/${ssh[2]}`)
  if (/^https:\/\/[^/]+/.test(remote)) return trim(remote)
  return null
}

/** The repository URL of a release: the Benchdog variable, else GitHub, else GitLab. */
function repositoryOf(env: Readonly<Record<string, string | undefined>>): string | null {
  const fromBenchdog = env['BENCHDOG_REPOSITORY_URL']
    ? httpsRemote(env['BENCHDOG_REPOSITORY_URL'])
    : null
  const fromGithub = env['GITHUB_REPOSITORY']
    ? `${(env['GITHUB_SERVER_URL'] || 'https://github.com').replace(/\/+$/, '')}/${env['GITHUB_REPOSITORY']}`
    : null
  const fromGitlab = env['CI_PROJECT_URL']?.startsWith('https://') ? env['CI_PROJECT_URL'] : null
  return fromBenchdog ?? fromGithub ?? fromGitlab
}

/** The repository and the commit of a release, from the environment variables (section 11.5). */
export function releaseCode(env: Readonly<Record<string, string | undefined>>): ReleaseCode {
  const out: ReleaseCode = {}
  const repositoryUrl = repositoryOf(env)
  if (repositoryUrl) out.repositoryUrl = repositoryUrl
  const commit = ['BENCHDOG_COMMIT', 'GITHUB_SHA', 'CI_COMMIT_SHA', 'SOURCE_VERSION']
    .map(name => env[name])
    .find(value => value !== undefined && COMMIT.test(value))
  if (commit) out.commit = commit.toLowerCase()
  return out
}
