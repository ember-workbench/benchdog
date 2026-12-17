import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { readCodeQuery, releaseCodeInfo } from '../src/code.js'
import { MAX_PATH_MAPS, MAX_PATH_MAP_CHARS, releaseCodeProblem } from '../src/release-code.js'

const NOW = Date.parse('2026-12-10T00:00:00.000Z')
beforeEach(() => void vi.useFakeTimers().setSystemTime(NOW))
afterEach(() => void vi.useRealTimers())

const readRange = (url: URL) => ({
  from: url.searchParams.get('from') ?? 'F',
  to: url.searchParams.get('to') ?? 'T',
})
const query = (qs: string) => readCodeQuery(new URL(`http://x/observe/code?${qs}`), readRange)

describe('readCodeQuery', () => {
  it('uses 7 days by default, and the days that the caller gives', () => {
    const day = 86_400_000
    expect(query('')).toEqual({
      query: { from: new Date(NOW - 7 * day).toISOString(), to: new Date(NOW + 1).toISOString() },
    })
    for (const days of [1, 14])
      expect(query(`days=${days}`)).toEqual({
        query: {
          from: new Date(NOW - days * day).toISOString(),
          to: new Date(NOW + 1).toISOString(),
        },
      })
    for (const days of ['2', 'x', '0', ''])
      expect(query(`days=${days}`)).toEqual({ problem: '"days" must be 1, 7 or 14' })
  })

  it('reads the range with the range reader when from or to is there, and ignores days', () => {
    expect(query('from=a&days=99')).toEqual({ query: { from: 'a', to: 'T' } })
    expect(query('to=b')).toEqual({ query: { from: 'F', to: 'b' } })
  })

  it('keeps the trimmed file, release and service, and drops empty ones', () => {
    expect(query('from=a&to=b&file=%20src/a.ts%20&release=r1&service=%20%20')).toEqual({
      query: { from: 'a', to: 'b', file: 'src/a.ts', release: 'r1' },
    })
    expect(query('from=a&to=b&service=api')).toEqual({
      query: { from: 'a', to: 'b', service: 'api' },
    })
  })

  it('reads a line only with a file', () => {
    const base = 'from=a&to=b'
    expect(query(`${base}&file=f&line=12`)).toEqual({
      query: { from: 'a', to: 'b', file: 'f' },
      line: 12,
    })
    const text = '"line" must be a whole number of 1 or more'
    for (const line of ['0', '-1', '1.5', 'x', '', '99999999999999999999'])
      expect(query(`${base}&file=f&line=${line}`)).toEqual({ problem: text })
    expect(query(`${base}&line=3`)).toEqual({ problem: '"line" needs "file"' })
    expect(query(`${base}&line=0`)).toEqual({ problem: text })
  })
})

describe('releaseCodeInfo', () => {
  const sha = 'ABCDEF1234567'
  const stored = {
    release: 'r',
    service: 's',
    repositoryUrl: 'https://git.test/stored',
    commit: 'aaaaaaa',
    pathMaps: [{ from: 'a', to: 'b' }],
    updatedAt: 't',
  }

  it('gives null when nothing gives a value', () => {
    expect(releaseCodeInfo(undefined, {})).toBeNull()
    expect(releaseCodeInfo(undefined, { 'vcs.ref.head.revision': 'zzz' })).toBeNull()
    expect(releaseCodeInfo(undefined, { 'vcs.repository.url.full': 'ssh://x/y' })).toBeNull()
  })

  it('reads the https URL and the commit of the resource, and lowercases the commit', () => {
    expect(
      releaseCodeInfo(undefined, {
        'vcs.repository.url.full': 'https://github.com/o/r.git',
        'vcs.ref.head.revision': sha,
      }),
    ).toEqual({
      repositoryUrl: 'https://github.com/o/r',
      commit: sha.toLowerCase(),
      pathMaps: [],
    })
    expect(releaseCodeInfo(undefined, { 'vcs.ref.head.revision': sha })).toEqual({
      commit: sha.toLowerCase(),
      pathMaps: [],
    })
    expect(
      releaseCodeInfo(undefined, { 'vcs.repository.url.full': 'https://github.com/o/r' }),
    ).toEqual({ repositoryUrl: 'https://github.com/o/r', pathMaps: [] })
  })

  it('lets the stored record win, value by value', () => {
    expect(
      releaseCodeInfo(stored, {
        'vcs.repository.url.full': 'https://github.com/o/r',
        'vcs.ref.head.revision': sha,
      }),
    ).toEqual({
      repositoryUrl: 'https://git.test/stored',
      commit: 'aaaaaaa',
      pathMaps: [{ from: 'a', to: 'b' }],
    })
    const { repositoryUrl: _url, ...noUrl } = stored
    expect(
      releaseCodeInfo(noUrl, { 'vcs.repository.url.full': 'https://github.com/o/r' }),
    ).toMatchObject({ repositoryUrl: 'https://github.com/o/r', commit: 'aaaaaaa' })
    const { commit: _commit, ...noCommit } = stored
    expect(releaseCodeInfo(noCommit, { 'vcs.ref.head.revision': sha })).toMatchObject({
      commit: sha.toLowerCase(),
    })
  })

  it('gives a stored record with no value as an empty info', () => {
    expect(
      releaseCodeInfo({ release: 'r', service: 's', pathMaps: [], updatedAt: 't' }, {}),
    ).toEqual({
      pathMaps: [],
    })
  })
})

describe('releaseCodeProblem', () => {
  const ok = { service: 'api' }
  const problem = (patch: Record<string, unknown>) => releaseCodeProblem({ ...ok, ...patch })

  it('accepts a body with only a service, and a full body', () => {
    expect(problem({})).toBeNull()
    expect(
      problem({
        repositoryUrl: 'https://git.test/o/r',
        commit: 'abc1234',
        pathMaps: [{ from: 'a', to: '' }],
      }),
    ).toBeNull()
  })

  it('needs a service of 1 to 200 characters', () => {
    for (const service of [undefined, 3, '', '  ', 'x'.repeat(201)])
      expect(problem({ service })).toBe('"service" is required')
    expect(problem({ service: 'x'.repeat(200) })).toBeNull()
  })

  it('needs an https URL with no credentials', () => {
    const text = '"repositoryUrl" must be an https URL'
    for (const url of [3, 'http://a.test/r', 'nope', 'https://u:p@a.test/r', 'https://u@a.test/r'])
      expect(problem({ repositoryUrl: url })).toBe(text)
  })

  it('needs 7 to 40 hex digits for a commit', () => {
    const text = '"commit" must be 7 to 40 hex digits'
    for (const commit of [3, 'abc12', 'xyz1234', 'a'.repeat(41)])
      expect(problem({ commit })).toBe(text)
    expect(problem({ commit: 'A'.repeat(40) })).toBeNull()
  })

  it('checks the path maps', () => {
    const text = `"pathMaps" has at most ${MAX_PATH_MAPS} maps, each with "from" and "to" of ${MAX_PATH_MAP_CHARS} characters or less`
    const map = { from: 'a', to: 'b' }
    for (const pathMaps of [
      'x',
      Array(MAX_PATH_MAPS + 1).fill(map),
      [null],
      [{ from: '', to: 'b' }],
      [{ from: 'a' }],
      [{ from: 3, to: 'b' }],
      [{ from: 'a'.repeat(MAX_PATH_MAP_CHARS + 1), to: 'b' }],
      [{ from: 'a', to: 'b'.repeat(MAX_PATH_MAP_CHARS + 1) }],
    ])
      expect(problem({ pathMaps })).toBe(text)
    expect(problem({ pathMaps: Array(MAX_PATH_MAPS).fill(map) })).toBeNull()
    expect(problem({ pathMaps: [{ from: 'a'.repeat(MAX_PATH_MAP_CHARS), to: 'b' }] })).toBeNull()
  })

  it('reports the first problem in the order service, URL, commit, path maps', () => {
    expect(problem({ repositoryUrl: 'x', commit: 'y', pathMaps: 'z' })).toBe(
      '"repositoryUrl" must be an https URL',
    )
    expect(problem({ commit: 'y', pathMaps: 'z' })).toBe('"commit" must be 7 to 40 hex digits')
  })
})
