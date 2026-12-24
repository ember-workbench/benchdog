import { readFileSync } from 'node:fs'

import { expect, it } from 'vitest'

import { MIGRATE_SPEC_VERSION } from '../src/index.js'

it('MIGRATE_SPEC_VERSION is the version in spec/MIGRATE_VERSION', () => {
  const file = new URL('../../../spec/MIGRATE_VERSION', import.meta.url)
  expect(MIGRATE_SPEC_VERSION).toBe(readFileSync(file, 'utf8').trim())
})
