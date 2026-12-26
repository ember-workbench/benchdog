import { execFile } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import type { EventsFile } from '@benchdog-ts/core'
import { afterEach, describe, expect, it } from 'vitest'

import { eventsCodegen, migrateLint } from '../src/index.js'

const bin = fileURLToPath(new URL('../dist/bin.js', import.meta.url))
const run = promisify(execFile)

/** Runs the binary, and gives its exit code and its two outputs. */
const benchdog = (...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> =>
  run(process.execPath, [bin, ...args]).then(
    out => ({ code: 0, ...out }),
    (e: { code: number; stdout: string; stderr: string }) => ({
      code: e.code,
      stdout: e.stdout,
      stderr: e.stderr,
    }),
  )

const folder = () => mkdtempSync(join(tmpdir(), 'benchdog-edges-'))

const closers: (() => void)[] = []
afterEach(() => closers.splice(0).forEach(close => close()))

/** A server that answers with JSON, and keeps the URL of each request. */
const api = async (answer: unknown) => {
  const urls: string[] = []
  const server = createServer((req, res) => {
    urls.push(req.url!)
    res.end(JSON.stringify(answer))
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  closers.push(() => server.close())
  return { urls, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

describe('the exit code', () => {
  it('is 0 with the help for no command and for help', async () => {
    for (const args of [[], ['help'], ['--help'], ['-h']]) {
      const { code, stdout } = await benchdog(...args)
      expect([code, stdout.split('\n')[0]]).toEqual([0, 'benchdog: the Benchdog command line'])
    }
  })

  it('is 2 for a command that does not exist', async () => {
    const { code, stdout, stderr } = await benchdog('audit-verfy', '--api', 'x')
    expect({ code, stdout, stderr }).toEqual({
      code: 2,
      stdout: '',
      stderr: 'benchdog has no command audit-verfy. For the commands, run: benchdog help\n',
    })
  })

  it('is 2 with one line for an error, because 1 is the answer of a check', async () => {
    const closed = await benchdog('audit-verify', '--api', 'http://127.0.0.1:1', '--env', 'x')
    expect([closed.code, closed.stderr.split('\n').length]).toEqual([2, 2])
    const noFile = await benchdog('refs', '--check', '--flags', '/no/such/file.json')
    expect([noFile.code, noFile.stderr]).toEqual([2, expect.stringMatching(/^ENOENT[^\n]*\n$/)])
    expect((await benchdog('refs', '--no-such-flag')).code).toBe(2)
  })
})

describe('audit-verify', () => {
  it('prints the answer for an environment whose name has a slash', async () => {
    const { url, urls } = await api({ valid: true })
    const { code, stdout } = await benchdog('audit-verify', '--api', `${url}/`, '--env', 'eu/live')
    expect([code, stdout]).toEqual([0, 'The audit chain of eu/live is valid.\n'])
    expect(urls).toEqual(['/environments/eu%2Flive/audit/verify'])
  })

  it('fails with code 1 for a broken chain', async () => {
    const { url } = await api({ valid: false, seq: 3, error: 'SEQ_GAP' })
    const { code, stdout } = await benchdog('audit-verify', '--api', url, '--env', 'live')
    expect([code, stdout]).toEqual([1, 'The audit chain of live is broken at entry 3: SEQ_GAP.\n'])
  })
})

describe('migrate --sql', () => {
  it('gives each kind of record its own retention', async () => {
    const kinds = ['traces', 'logs', 'events', 'rejects', 'replays']
    const flags = kinds.flatMap((kind, i) => [`--${kind}-days`, String(101 + i)])
    const { stdout } = await benchdog('migrate', '--sql', ...flags)
    for (const i of kinds.keys()) expect(stdout).toContain(`toIntervalDay(${101 + i})`)
  })
})

describe('migrate lint', () => {
  it('counts the linter that is missing or that fails', async () => {
    const dir = folder()
    writeFileSync(join(dir, 'manage.py'), '')
    const lint = (strict: boolean, code = 0) =>
      migrateLint({ dir, strict, runLinters: true, run: () => ({ code, output: 'bad\n' }) })
    const missing = ': linter_missing: django-migration-linter is not in the app.'
    expect((await lint(false)).output).toContain(`warning${missing}`)
    expect(await lint(false)).toMatchObject({
      code: 0,
      output: expect.stringMatching(/0 errors, 1 w/),
    })
    expect(await lint(true)).toMatchObject({
      code: 1,
      output: expect.stringMatching(/1 errors, 0 w/),
    })
    writeFileSync(join(dir, 'requirements.txt'), 'django-migration-linter==5\n')
    expect(await lint(true)).toMatchObject({ code: 0 })
    expect(await lint(false, 3)).toEqual({
      code: 1,
      output:
        'error: linter_failed: django-migration-linter\nbad\n0 migrations, 1 errors, 0 warnings, 0 allowed.\n',
    })
  })
})

describe('events codegen', () => {
  /** An events file with one event. */
  const events = (name: string, schema: object): EventsFile =>
    ({ events: { [name]: { type: 'object', ...schema } } }) as unknown as EventsFile
  const text = 'One.\nTwo """ */ \\d'
  const check = async (command: string, args: string[], source: string) => {
    const path = join(folder(), 'generated')
    writeFileSync(path, source)
    return (await run(command, [...args, path])).stdout
  }

  it('writes a description with more than one line as a comment', () => {
    const file = events('a.b', { description: text })
    expect(eventsCodegen(file, 'ruby')).toContain('  # One.\n  # Two """ */ \\d\n  class AB')
    expect(eventsCodegen(file, 'ts')).toContain('  /** One.\nTwo """ *\\/ \\d */\n')
    expect(eventsCodegen(file, 'python')).toContain('"""One.\nTwo \\"\\"\\" */ \\\\d"""')
  })

  it('writes an event name as text of the language', async () => {
    const name = 'a\'b "#{1 + 1}" \\'
    const file = events(name, { description: text })
    expect(eventsCodegen(file, 'ts')).toContain(`  'a\\'b "#{1 + 1}" \\\\': {`)
    const print = 'print BenchdogEvents::AB11::EVENT_NAME'
    expect(await check('ruby', [], `${eventsCodegen(file, 'ruby')}\n${print}`)).toBe(name)
    const python = `${eventsCodegen(file, 'python')}\nprint(AB11.EVENT_NAME, end="")\n`
    expect(await check('python3', [], python)).toBe(name)
  })

  it('refuses two events with one class name', () => {
    const file = {
      events: { ...events('order.placed', {}).events, ...events('order_placed', {}).events },
    } as EventsFile
    for (const language of ['ruby', 'python'] as const) {
      expect(() => eventsCodegen(file, language)).toThrow(
        'The events "order.placed" and "order_placed" have the same class name OrderPlaced.',
      )
    }
    expect(eventsCodegen(file, 'ts')).toContain("'order_placed'")
  })
})
