import { execFileSync } from 'node:child_process'

import { httpsRemote } from '@benchdog-ts/core'
import type { PathMap } from '@benchdog-ts/core'

/** Options for {@link setReleaseCode}. */
export interface ReleaseSetOptions {
  /** The admin API URL, for example `https://shop.example/benchdog/api`. */
  api: string
  environment: string
  /** The release: `service.version`. */
  release: string
  service: string
  /** The repository URL. Default: `git remote get-url origin`, as https. */
  repositoryUrl?: string
  /** The commit. Default: `git rev-parse HEAD`. */
  commit?: string
  pathMaps: PathMap[]
  token?: string
  /** The audit reason. */
  reason: string
  /** Runs git with the arguments, and gives its output. Default: the git of the system. */
  git?: (args: string[]) => string
  fetch?: typeof globalThis.fetch
}

const systemGit = (args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })

/** A `--path-map` value (`from=to`) as a path map, or `null`. */
export function parsePathMap(text: string): PathMap | null {
  const at = text.indexOf('=')
  if (at <= 0) return null
  return { from: text.slice(0, at), to: text.slice(at + 1) }
}

/** Reads git output, and gives an empty text when git fails. */
function readGit(git: (args: string[]) => string, args: string[]): string {
  try {
    return git(args).trim()
  } catch {
    return ''
  }
}

/** The body of the request: the repository and the commit only when they are known. */
function releaseBody(
  options: ReleaseSetOptions,
  repositoryUrl: string | undefined,
  commit: string | undefined,
): string {
  return JSON.stringify({
    environment: options.environment,
    service: options.service,
    ...(repositoryUrl ? { repositoryUrl } : {}),
    ...(commit ? { commit } : {}),
    pathMaps: options.pathMaps,
    reason: options.reason,
  })
}

/** The repository and the commit: from the options, else from git. */
function repositoryAndCommit(options: ReleaseSetOptions): {
  repositoryUrl: string | undefined
  commit: string | undefined
} {
  const git = options.git ?? systemGit
  const repositoryUrl =
    options.repositoryUrl ??
    (httpsRemote(readGit(git, ['remote', 'get-url', 'origin'])) || undefined)
  const commit = options.commit ?? (readGit(git, ['rev-parse', 'HEAD']) || undefined)
  return { repositoryUrl, commit }
}

/** The line that the command prints for a saved release. */
function releaseLine(
  where: string,
  saved: { repositoryUrl?: string; commit?: string },
  maps: number,
): string {
  return `${where} → ${saved.repositoryUrl ?? '(no repository)'} @ ${(saved.commit ?? '-').slice(0, 7)} (${maps} path map${maps === 1 ? '' : 's'})`
}

/** Throws the problem of the API as an error with the service and the release. */
async function throwApiProblem(response: Response, where: string): Promise<never> {
  const problem = (await response.json().catch(() => ({}))) as { title?: string }
  throw new Error(`${where}: the API answered ${response.status} ${problem.title ?? ''}`.trim())
}

/**
 * Sets the code metadata of a service in a release with `PUT /observe/releases/<release>`. With
 * no repository or commit, it reads them from git. Gives the line that the command prints.
 */
export async function setReleaseCode(options: ReleaseSetOptions): Promise<string> {
  const { repositoryUrl, commit } = repositoryAndCommit(options)
  const send = options.fetch ?? globalThis.fetch
  const base = options.api.replace(/\/$/, '')
  const response = await send(`${base}/observe/releases/${encodeURIComponent(options.release)}`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    body: releaseBody(options, repositoryUrl, commit),
  })
  const where = `${options.service} ${options.release}`
  if (!response.ok) return throwApiProblem(response, where)
  const saved = (await response.json()) as { repositoryUrl?: string; commit?: string }
  return releaseLine(where, saved, options.pathMaps.length)
}
