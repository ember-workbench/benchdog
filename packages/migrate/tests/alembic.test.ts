import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { compilePlan } from '../src/compiler/index.js'

const dir = join(
  fileURLToPath(new URL('../../../spec', import.meta.url)),
  'vectors/migrate/compile',
)
const NOW = new Date('2026-12-12T07:00:00Z')
const text = readFileSync(join(dir, 'alembic_normalize_email/plan.yaml'), 'utf8')

const compiled = (plan: string, options: object) => {
  const result = compilePlan(plan, { now: NOW, ...options })
  if (!result.ok) throw new Error(JSON.stringify(result.problems))
  return result
}

describe('the Alembic migrations', () => {
  it('put the contract after the expand migration when no head is given', () => {
    const first = compiled(text, { latest: 'a1b2c3d4e5f6' })
    const second = compiled(text, { contract: true, previous: first.manifest })
    const expand = second.manifest.migrations.expand!.version
    expect(second.manifest.host.contractAfter).toBe(expand)
    expect(second.files.find(file => /contract.*\.py$/.test(file.path))!.content).toContain(
      `down_revision = "${expand}"`,
    )
  })

  it('put the contract after a head that moved', () => {
    const first = compiled(text, { latest: 'a1b2c3d4e5f6' })
    const second = compiled(text, { contract: true, previous: first.manifest, latest: 'ffff0000' })
    expect(second.manifest.host.contractAfter).toBe('ffff0000')
  })

  it('double a percent sign for the drivers of PostgreSQL and MySQL only', () => {
    const percent = text.replace('"lower(trim(email))"', `"replace(lower(email), '%', '')"`)
    const expand = (plan: string): string => compiled(plan, {}).files[0]!.content
    expect(expand(percent)).toContain(`'%%'`)
    const sqlite = percent.replace('store: postgres', 'store: sqlite')
    expect(expand(sqlite)).toContain(`'%'`)
    expect(expand(sqlite)).not.toContain(`'%%'`)
  })
})
