// The code links of the dashboard (OBSERVE.md section 11.5, FR-15 of the code links PRD). The
// browser builds each link: the server never calls the repository host (NFR-4).
import { codeHost, hostLink, httpsRemote, inApp, mapPath, sourcePath } from '@benchdog-ts/core'
import type { CodeHostKind, PathMap } from '@benchdog-ts/core'

import { EDITORS, editorLink } from './editor-links.ts'
import type { EditorId } from './editor-links.ts'

/** The link to a commit on the repository host, or `null` for a host that is not allowed. */
export function commitUrl(
  repositoryUrl: string,
  commit: string,
  hosts: Readonly<Record<string, CodeHostKind>> = {},
): string | null {
  const host = codeHost(repositoryUrl, hosts)
  if (!host || !/^[0-9a-fA-F]{7,40}$/.test(commit)) return null
  const sha = commit.toLowerCase()
  if (host.kind === 'gitlab') return `${host.base}/-/commit/${sha}`
  if (host.kind === 'bitbucket') return `${host.base}/commits/${sha}`
  return `${host.base}/commit/${sha}`
}

/** The code metadata of a release, as the API gives it. */
export interface ReleaseCode {
  repositoryUrl?: string
  commit?: string
  pathMaps: PathMap[]
}

/** The editor of the viewer and the folder of their checkout. */
export interface EditorChoice {
  id: EditorId
  root: string
}

export interface CodeLinkInput {
  /** The file of the frame, span or record. */
  file: string
  line?: number
  /** The release name, for the hint. */
  releaseName?: string
  /** The code metadata of the service and release, or `null`. */
  release: ReleaseCode | null
  /** More code hosts of the server config. */
  hosts?: Readonly<Record<string, CodeHostKind>>
  /** The editor, or `null` when the viewer has no folder. */
  editor: EditorChoice | null
}

export interface CodeLinkTarget {
  /** The path in the repository: the path maps of the release applied. */
  path: string
  line?: number
  inApp: boolean
  /** The link on the repository host, or `null` (NFR-4). */
  host: { url: string; name: string } | null
  editor: { url: string; name: string } | null
  /** What to do to get a host link, or `''`. */
  hint: string
}

const HOST_NAMES: Record<CodeHostKind, string> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  bitbucket: 'Bitbucket',
}

/**
 * The code link of a file and a line (FR-15): the link on the repository host at the commit of
 * the release, with the path maps of the service, and the link that opens the file in the editor.
 * A library file gets no host link. With no repository, the path shows as text, with a hint.
 */
export function codeLink(input: CodeLinkInput): CodeLinkTarget {
  const path = mapPath(sourcePath(input.file), input.release?.pathMaps ?? [])
  const app = inApp(input.file) && inApp(path)
  const host = app ? hostTarget(input, path) : null
  return {
    path,
    ...(input.line ? { line: input.line } : {}),
    inApp: app,
    host,
    editor: editorTarget(input, path),
    hint:
      app && !host
        ? `Set the repository of release ${input.releaseName || '(no release)'} to link to GitHub`
        : '',
  }
}

/** The link on the repository host at the commit of the release, or `null`. */
function hostTarget(input: CodeLinkInput, path: string): CodeLinkTarget['host'] {
  const repo = input.release?.repositoryUrl ?? ''
  const hosts = input.hosts ?? {}
  const kind = codeHost(repo, hosts)?.kind
  if (!kind) return null
  const url = hostLink(repo, input.release?.commit ?? '', path, input.line ?? 1, hosts)
  return url ? { url, name: HOST_NAMES[kind] } : null
}

/** The link that opens the file in the editor, or `null` when the viewer has no folder. */
function editorTarget({ editor, line }: CodeLinkInput, path: string): CodeLinkTarget['editor'] {
  if (!editor?.root) return null
  return {
    url: editorLink(editor.id, editor.root, path, line ?? 1),
    name: EDITORS.find(e => e.id === editor.id)?.name ?? editor.id,
  }
}

/**
 * The library of a file: the package after `node_modules/`, the gem with no version, or the
 * module after `site-packages/`.
 */
export function libraryName(file: string): string {
  const npm = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(file)
  if (npm) return npm[1]!
  const gem = /gems\/([^/]+?)-\d[^/]*\//.exec(file)
  if (gem) return gem[1]!
  const py = /(?:site|dist)-packages\/([^/]+)/.exec(file)
  if (py) return py[1]!
  return file.split('/').filter(Boolean)[0] ?? file
}

/** A stored code metadata record (`GET /observe/code/releases`). */
export interface StoredReleaseCode extends ReleaseCode {
  release: string
  service: string
}

/**
 * The code metadata of a service and release: the stored record, and else the `vcs.*` resource
 * attributes of the span or the record. A stored value wins, as in the trace route (FR-11).
 */
export function releaseCodeOf(
  stored: readonly StoredReleaseCode[],
  service: string,
  resource: Record<string, string>,
): ReleaseCode | null {
  const release = resource['service.version'] ?? ''
  const own = stored.find(r => r.service === service && r.release === release)
  const repositoryUrl = own?.repositoryUrl ?? remoteOf(resource)
  const commit = own?.commit ?? commitOf(resource)
  const code = {
    ...(repositoryUrl ? { repositoryUrl } : {}),
    ...(commit ? { commit } : {}),
  }
  if (own) return { ...code, pathMaps: own.pathMaps ?? [] }
  return repositoryUrl || commit ? { ...code, pathMaps: [] } : null
}

/** The https URL of the repository in the resource attributes, or `null`. */
function remoteOf(resource: Record<string, string>): string | null {
  const url = resource['vcs.repository.url.full']
  return url ? httpsRemote(url) : null
}

/** The commit in the resource attributes, in lowercase, or `null`. */
function commitOf(resource: Record<string, string>): string | null {
  const sha = resource['vcs.ref.head.revision']
  return sha && /^[0-9a-fA-F]{7,40}$/.test(sha) ? sha.toLowerCase() : null
}

/** The fields of a log search (FR-17): `trace:`, `span:`, `code:<file>[:<line>]` and text. */
export interface LogSearchFields {
  q: string
  traceId?: string
  spanId?: string
  codeFile?: string
  codeLine?: number
}

/** What one field of a log search sets, or `null` when it is not a field. */
function fieldOf(field: string, value: string): Partial<LogSearchFields> | null {
  if (field === 'trace') return { traceId: value }
  if (field === 'span') return { spanId: value }
  if (field !== 'code') return null
  const m = /^(.*):(\d+)$/.exec(value)
  return m ? { codeFile: m[1], codeLine: Number(m[2]) } : { codeFile: value }
}

/** Reads the fields of a log search. The words with no field are the text. */
export function parseLogSearch(text: string): LogSearchFields {
  const fields: LogSearchFields = { q: '' }
  const words: string[] = []
  for (const word of text.trim().split(/\s+/).filter(Boolean)) {
    const [field, value = ''] = word.split(/:(.*)/s) as [string, string]
    const read = value ? fieldOf(field, value) : null
    if (read) Object.assign(fields, read)
    else words.push(word)
  }
  fields.q = words.join(' ')
  return fields
}
