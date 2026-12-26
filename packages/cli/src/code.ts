import { execFileSync } from 'node:child_process'
import { isAbsolute, relative, resolve, sep } from 'node:path'

/** Options for {@link codeTelemetry}. */
export interface CodeCommandOptions {
  /** The admin API URL, for example `https://shop.example/benchdog/api`. */
  api: string
  environment: string
  /** `<file>` or `<file>:<line>`. An absolute path is made relative to the git root. */
  target: string
  /** 1, 7 or 14. */
  days: number
  /** Print the response of `GET /observe/code`. */
  json: boolean
  token?: string
  /** The folder of the command. Default: the current folder. */
  cwd?: string
  /** Runs git with the arguments, and gives its output. */
  git?: (args: string[]) => string
  fetch?: typeof globalThis.fetch
}

interface Line {
  line: number
  function: string
  service: string
  spans: number
  p95Ms: number
  errors: number
  issues: string[]
  logs: Record<string, number>
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** The empty text of the Code page (FR-18). */
const NONE = (days: number) =>
  `No spans, errors or logs from this file in the last ${days} days. Code origin needs SDK 0.7 or later.`

type Send = typeof globalThis.fetch
type Result = { code: number; output: string }
type AuthInit = { headers: { authorization: string } } | Record<string, never>
interface CodeData {
  file: string
  service: string
  lines: Line[]
}

/** Parses `<file>` or `<file>:<line>`. */
function parseTarget(target: string): { file: string; line: number | undefined } {
  const match = /^(.*?)(?::(\d+))?$/.exec(target.trim())
  return { file: match?.[1] ?? target, line: match?.[2] ? Number(match[2]) : undefined }
}

/** Makes an absolute path relative to the git root. Gives a failure result for a bad path. */
function relativeToRoot(
  file: string,
  git: (args: string[]) => string,
): { file: string } | { failure: Result } {
  if (!isAbsolute(file)) return { file }
  let root: string
  try {
    root = git(['rev-parse', '--show-toplevel']).trim()
  } catch {
    return {
      failure: {
        code: 2,
        output: `${file} is absolute, and the folder is not in a git repository\n`,
      },
    }
  }
  const rel = relative(root, resolve(file))
  if (rel.startsWith('..') || isAbsolute(rel)) {
    return { failure: { code: 2, output: `${file} is outside the git root ${root}\n` } }
  }
  return { file: rel.split(sep).join('/') }
}

const sumLogs = (l: Line) => Object.values(l.logs).reduce((a, b) => a + b, 0)

/** The text of the issues of one line. */
async function issueNames(
  l: Line,
  context: { send: Send; base: string; headers: AuthInit; options: CodeCommandOptions },
): Promise<string> {
  const { send, base, headers, options } = context
  const to = Date.now()
  const iq = new URLSearchParams({
    environment: options.environment,
    from: new Date(to - options.days * 86_400_000).toISOString(),
    to: new Date(to + 1).toISOString(),
  })
  const issues = (await (await send(`${base}/observe/issues?${iq}`, headers)).json()) as {
    issues?: { fingerprint: string; type: string; message: string }[]
  }
  const names = l.issues
    .map(fp => issues.issues?.find(i => i.fingerprint === fp))
    .filter(Boolean)
    .map(i => `${i!.type}: ${i!.message}`)
  return `${plural(l.errors, 'error')} in ${plural(l.issues.length, 'issue')}${names.length ? `: ${names.join(', ')}` : ''}`
}

/** What the sections of the output show: the file, its data and the days. */
interface View {
  file: string
  data: CodeData
  days: number
}

/** The lines of the output for one line of a file. */
async function lineSection(
  l: Line,
  view: View,
  context: Parameters<typeof issueNames>[1],
): Promise<string[]> {
  const { file, data, days } = view
  const out = [`${file}:${l.line} ${l.function} (${l.service || data.service}, last ${days} days)`]
  if (l.errors) out.push(await issueNames(l, context))
  out.push(`${plural(l.spans, 'span')}, ${plural(sumLogs(l), 'log')}`)
  return out
}

/** The lines of the output for a whole file. */
function fileSection(lines: Line[], { file, data, days }: View): string[] {
  const out = [`${file} (${data.service}, last ${days} days)`]
  for (const l of lines) {
    const p95 = l.spans ? ` (p95 ${Math.round(l.p95Ms)} ms)` : ''
    out.push(
      `  ${l.line} ${l.function}: ${plural(l.spans, 'span')}${p95}, ${plural(l.errors, 'error')}, ${plural(sumLogs(l), 'log')}`,
    )
  }
  return out
}

/** Asks the API for the telemetry of a file. Gives a failure result for an error of the API. */
async function requestCode(
  options: CodeCommandOptions,
  file: string,
  context: { send: Send; base: string; headers: AuthInit },
): Promise<{ data: CodeData } | { failure: Result }> {
  const q = new URLSearchParams({
    environment: options.environment,
    file,
    days: String(options.days),
  })
  const response = await context.send(`${context.base}/observe/code?${q}`, context.headers)
  if (response.ok) return { data: (await response.json()) as CodeData }
  const problem = (await response.json().catch(() => ({}))) as { title?: string }
  return {
    failure: {
      code: 1,
      output: `The API answered ${response.status} ${problem.title ?? ''}`.trim() + '\n',
    },
  }
}

/** The link of the Code page for a file, or for a line of a file. */
function dashboardLink(base: string, file: string, line: number | undefined): string {
  const suffix = line === undefined ? '' : `&line=${line}`
  return `${base.replace(/\/api$/, '')}/#/code?file=${encodeURIComponent(file)}${suffix}`
}

/** Runs git: the function of the options, else the git of the system. */
const gitOf = (options: CodeCommandOptions): ((args: string[]) => string) =>
  options.git ?? (args => execFileSync('git', args, { cwd: options.cwd, encoding: 'utf8' }))

/** How to ask the API: the fetch, the URL with no `/` at the end, and the token. */
const connectionOf = (
  options: CodeCommandOptions,
): { send: Send; base: string; headers: AuthInit } => ({
  send: options.fetch ?? globalThis.fetch,
  base: options.api.replace(/\/$/, ''),
  headers: options.token ? { headers: { authorization: `Bearer ${options.token}` } } : {},
})

/**
 * `benchdog code <file>[:<line>]` (FR-19): the telemetry of a file or a line, and the link of the
 * Code page. Gives the text to print and the exit code: 2 for a path outside the git root.
 */
export async function codeTelemetry(options: CodeCommandOptions): Promise<Result> {
  const { file: path, line } = parseTarget(options.target)
  const resolved = relativeToRoot(path, gitOf(options))
  if ('failure' in resolved) return resolved.failure
  const { file } = resolved

  const connection = connectionOf(options)
  const answer = await requestCode(options, file, connection)
  if ('failure' in answer) return answer.failure
  const { data } = answer
  if (options.json) return { code: 0, output: `${JSON.stringify(data, null, 2)}\n` }

  const lines = line === undefined ? data.lines : data.lines.filter(l => l.line === line)
  if (!lines.length) return { code: 0, output: `${NONE(options.days)}\n` }

  const view: View = { file, data, days: options.days }
  const out =
    line === undefined
      ? fileSection(lines, view)
      : await lineSection(lines[0]!, view, { ...connection, options })
  out.push(dashboardLink(connection.base, file, line))
  return { code: 0, output: `${out.join('\n')}\n` }
}
