import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { describe, expect, it } from 'vitest'

const bin = fileURLToPath(new URL('../dist/bin.js', import.meta.url))
const plan = fileURLToPath(
  new URL('../../../spec/vectors/migrate/compile/split_customer_name/plan.yaml', import.meta.url),
)

interface Run {
  code: number
  stdout: string
  stderr: string
}

/** Runs the binary of the command line, and gives its exit code and its two outputs. */
async function benchdog(...args: string[]): Promise<Run> {
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [bin, ...args], {
      encoding: 'utf8',
    })
    return { code: 0, stdout, stderr }
  } catch (e) {
    const error = e as { code: number; stdout: string; stderr: string }
    return { code: error.code, stdout: error.stdout, stderr: error.stderr }
  }
}

const railsApp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'benchdog-bin-'))
  writeFileSync(join(dir, 'Gemfile.lock'), 'GEM\n  specs:\n    railties (8.0.2)\n')
  return dir
}

describe('benchdog migrate (the plan commands)', () => {
  it('init writes the ledger migration of Rails', async () => {
    const dir = railsApp()
    const run = await benchdog('migrate', 'init', '--dir', dir, '--migrator', 'rails')
    expect(run.code).toBe(0)
    expect(run.stdout).toMatch(/^wrote db\/migrate\/\d+_create_benchdog_migrate_ledger\.rb\n/)
  })

  it('init passes the store, the folder and the head to the SQL migrators', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'benchdog-bin-'))
    const run = await benchdog(
      ...['migrate', 'init', '--dir', dir, '--migrator', 'alembic', '--store', 'mysql'],
      ...['--migrations-dir', 'db/steps', '--head', 'abc123'],
    )
    expect(run.code).toBe(0)
    expect(run.stdout).toContain('wrote db/steps/')
  })

  it('init shows how to add the ledger app of Django', async () => {
    const run = await benchdog('migrate', 'init', '--dir', railsApp(), '--migrator', 'django')
    expect(run.stdout).toContain('benchdog_migrate.django')
  })

  it('lint prints the summary of a clean chain', async () => {
    const dir = railsApp()
    mkdirSync(join(dir, 'db/migrate'), { recursive: true })
    const run = await benchdog('migrate', 'lint', '--dir', dir, '--strict', '--migrator', 'rails')
    expect(run.code).toBe(1)
    expect(run.stdout).toContain('linter_missing: strong_migrations')
    expect(run.stdout).toContain('0 migrations, 1 errors, 0 warnings, 0 allowed.')
  })

  it('lint fails with code 2 for a folder that is not an app', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'benchdog-bin-'))
    const run = await benchdog('migrate', 'lint', '--dir', dir)
    expect(run.code).toBe(2)
    expect(run.stderr).toContain('migrate lint did not find a Rails or a Django app')
  })

  it('lint passes --base to git, and fails with code 2 when git fails', async () => {
    const dir = railsApp()
    const run = await benchdog(
      'migrate',
      'lint',
      '--dir',
      dir,
      '--migrator',
      'rails',
      '--base',
      'x',
    )
    expect(run.code).toBe(2)
    expect(run.stderr).toContain('git diff failed')
  })

  it('check prints the hash of a valid plan, and writes no file', async () => {
    const dir = railsApp()
    const run = await benchdog('migrate', 'check', plan, '--dir', dir)
    expect(run.code).toBe(0)
    expect(run.stdout).toMatch(/is valid\. Hash: /)
    expect(existsSync(join(dir, 'db/migrate'))).toBe(false)
  })

  it('compile writes the files of a plan, with the options of the command line', async () => {
    const dir = railsApp()
    const run = await benchdog(
      ...['migrate', 'compile', plan, '--dir', dir, '--rails-version', '7.1'],
      ...['--model', 'Customer', '--migrations-dir', 'db/migrate'],
    )
    expect(run.code).toBe(0)
    expect(run.stdout).toContain('Plan hash: ')
    expect(existsSync(join(dir, 'db/migrate'))).toBe(true)
  })

  it('compile and check need a plan file', async () => {
    for (const sub of ['compile', 'check']) {
      const run = await benchdog('migrate', sub, '--dir', railsApp())
      expect(run.code).toBe(2)
      expect(run.stderr).toBe(`migrate ${sub} needs a plan file\n`)
    }
  })
})

/** A server for the API of `releases set`. It keeps the requests that it gets. */
async function withApi<T>(
  status: number,
  body: unknown,
  use: (url: string, seen: { method?: string; url?: string; body: string }[]) => Promise<T>,
): Promise<T> {
  const seen: { method?: string; url?: string; body: string }[] = []
  const server = createServer((request: IncomingMessage, response) => {
    let text = ''
    request.on('data', chunk => (text += String(chunk)))
    request.on('end', () => {
      seen.push({ method: request.method, url: request.url, body: text })
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    })
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  try {
    return await use(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api`, seen)
  } finally {
    server.close()
  }
}

describe('benchdog releases', () => {
  it('needs the word set and a release', async () => {
    for (const args of [['releases'], ['releases', 'set'], ['releases', 'set', '--api']]) {
      const run = await benchdog(...args)
      expect(run.code).toBe(2)
      expect(run.stderr).toBe('releases needs: set <release>\n')
    }
  })

  it('needs the flags of the command', async () => {
    const run = await benchdog('releases', 'set', 'shop.1', '--api', 'http://x')
    expect(run.code).toBe(2)
    expect(run.stderr).toContain('releases set needs --api <url>, --env <name>')
  })

  it('refuses a path map that is not from=to', async () => {
    const run = await benchdog(
      ...['releases', 'set', 'shop.1', '--api', 'http://x', '--env', 'staging'],
      ...['--service', 'shop', '--reason', 'CI', '--path-map', 'nothing'],
    )
    expect(run.code).toBe(2)
    expect(run.stderr).toBe('--path-map nothing must be <from>=<to>\n')
  })

  it('sends the release to the API and prints one line', async () => {
    await withApi(
      200,
      { repositoryUrl: 'https://github.com/a/b', commit: '3f9a2c1d' },
      async (api, seen) => {
        const run = await benchdog(
          ...['releases', 'set', 'shop.1', '--api', api, '--env', 'staging', '--service', 'shop'],
          ...['--reason', 'CI', '--repo', 'https://github.com/a/b', '--commit', '3f9a2c1d'],
          ...['--path-map', '/app/=api/', '--token', 't0ken'],
        )
        expect(run.stdout).toBe('shop shop.1 → https://github.com/a/b @ 3f9a2c1 (1 path map)\n')
        expect(seen).toHaveLength(1)
        expect(seen[0]!.method).toBe('PUT')
        expect(seen[0]!.url).toBe('/api/observe/releases/shop.1')
        expect(JSON.parse(seen[0]!.body)).toEqual({
          environment: 'staging',
          service: 'shop',
          repositoryUrl: 'https://github.com/a/b',
          commit: '3f9a2c1d',
          pathMaps: [{ from: '/app/', to: 'api/' }],
          reason: 'CI',
        })
      },
    )
  })

  it('fails with code 2 and the problem of the API', async () => {
    await withApi(422, { title: 'bad' }, async api => {
      const run = await benchdog(
        ...['releases', 'set', 'shop.1', '--api', api, '--env', 'staging', '--service', 'shop'],
        ...['--reason', 'CI', '--repo', 'https://github.com/a/b', '--commit', 'abc'],
      )
      expect(run.code).toBe(2)
      expect(run.stderr).toBe('shop shop.1: the API answered 422 bad\n')
    })
  })
})
