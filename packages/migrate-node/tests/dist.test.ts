import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { initFiles } from '@benchdog-ts/migrate/compiler'
import { describe, expect, it } from 'vitest'

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(PACKAGE, 'dist')
const MIGRATE = join(PACKAGE, '../migrate')

// The tests of the build output. They run after `pnpm build` of this package and of
// `@benchdog-ts/migrate`. With no build, they do not run.
const built = existsSync(join(DIST, 'bin.js')) && existsSync(join(MIGRATE, 'dist/index.js'))

describe.skipIf(!built)('the built package', () => {
  const scripts = (): string[] => readdirSync(DIST).filter(name => name.endsWith('.js'))

  it('keeps the node: prefix of the SQLite module, and has no old chunk', () => {
    expect(scripts().sort()).toEqual(['bin.js', 'index.js'])
    for (const name of scripts()) {
      const text = readFileSync(join(DIST, name), 'utf8')
      expect(text).toContain('node:sqlite')
      expect(text).not.toMatch(/import\(\s*['"]sqlite['"]\s*\)/)
    }
  })

  it('runs the command on a SQLite file with node:sqlite, with no better-sqlite3', () => {
    // A copy of the build in a directory that has only `@benchdog-ts/migrate`: the driver
    // better-sqlite3 does not resolve there.
    const dir = mkdtempSync(join(tmpdir(), 'benchdog-migrate-dist-'))
    try {
      cpSync(DIST, join(dir, 'dist'), { recursive: true })
      mkdirSync(join(dir, 'node_modules/@benchdog-ts'), { recursive: true })
      symlinkSync(MIGRATE, join(dir, 'node_modules/@benchdog-ts/migrate'), 'dir')
      mkdirSync(join(dir, 'db/migrations'), { recursive: true })
      for (const file of initFiles({
        migrator: 'sql',
        store: 'sqlite',
        now: new Date(0),
        dir: 'db/migrations',
      })) {
        writeFileSync(join(dir, file.path), file.content)
      }
      const run = (...args: string[]): string =>
        execFileSync(process.execPath, [join(dir, 'dist/bin.js'), ...args], {
          cwd: dir,
          env: { PATH: process.env.PATH, DATABASE_URL: `sqlite:${join(dir, 'app.db')}` },
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      expect(() =>
        execFileSync(process.execPath, ['-e', "import('better-sqlite3')"], {
          cwd: dir,
          stdio: 'ignore',
        }),
      ).toThrow()
      run('migrate', 'pre')
      expect(run('status')).toBe('')
      expect(existsSync(join(dir, 'app.db'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
