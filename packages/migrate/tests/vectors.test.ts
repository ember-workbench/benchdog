import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import {
  APPROVAL,
  AUTOMATION_OK,
  CAPABILITIES,
  GATES,
  PHASES,
  RETREATS,
  ROLLBACK_FROM,
  STATUSES,
  backfillConfig,
  behaviour,
  compareValues,
  nextBatch,
  transition,
  validatePlan,
  verifyPolicy,
} from '../src/index.js'
import type {
  BackfillConfig,
  BackfillSignals,
  CompareRules,
  Facts,
  MigrationState,
  Phase,
  Plan,
  Status,
  TransitionRequest,
  VerifyPolicy,
} from '../src/index.js'

const vectors = <T>(name: string): T =>
  JSON.parse(
    readFileSync(new URL(`../../../spec/vectors/migrate/${name}.json`, import.meta.url), 'utf8'),
  ) as T

describe('spec/vectors/migrate/phases.json', () => {
  const doc = vectors<Record<string, unknown>>('phases')

  it('has the phases, the gates and the edges of the core', () => {
    expect(doc.phases).toEqual([...PHASES])
    expect(doc.statuses).toEqual([...STATUSES])
    expect(doc.gates).toEqual(GATES)
    expect(doc.automationOk).toEqual([...AUTOMATION_OK].sort())
    expect(doc.approval).toEqual([...APPROVAL].sort())
    expect(doc.retreats).toEqual(RETREATS)
    expect(doc.rollbackFrom).toEqual(ROLLBACK_FROM)
  })
})

describe('spec/vectors/migrate/transitions.json', () => {
  interface Case {
    name: string
    state: MigrationState
    request: Omit<TransitionRequest, 'facts'> & { facts?: Facts | 'good' }
    policy?: VerifyPolicy
    expect: unknown
  }
  const doc = vectors<{ policy: VerifyPolicy; facts: Facts; cases: Case[] }>('transitions')

  for (const c of doc.cases) {
    it(c.name, () => {
      const facts = c.request.facts === 'good' ? doc.facts : c.request.facts
      const request = { ...c.request, facts } as TransitionRequest
      expect(transition(c.state, request, c.policy ?? doc.policy)).toEqual(c.expect)
    })
  }
})

describe('spec/vectors/migrate/behaviour.json', () => {
  interface Case {
    name: string
    phase: Phase
    status: Status
    variant: string | null
    expect: unknown
  }
  for (const c of vectors<{ cases: Case[] }>('behaviour').cases) {
    it(c.name, () => expect(behaviour(c.phase, c.status, c.variant)).toEqual(c.expect))
  }
})

describe('spec/vectors/migrate/capabilities.json', () => {
  it('has the capabilities of the core', () => {
    expect(vectors<{ stores: unknown }>('capabilities').stores).toEqual(CAPABILITIES)
  })
})

describe('spec/vectors/migrate/plan.json', () => {
  interface Doc {
    cases: { name: string; plan: Plan; expect: string[] }[]
    config: { name: string; plan: Plan; expect: BackfillConfig }[]
    policy: { name: string; plan: Plan; expect: VerifyPolicy }[]
  }
  const doc = vectors<Doc>('plan')

  for (const c of doc.cases) {
    it(`validatePlan: ${c.name}`, () => expect(validatePlan(c.plan)).toEqual(c.expect))
  }
  for (const c of doc.config) {
    it(`backfillConfig: ${c.name}`, () => expect(backfillConfig(c.plan)).toEqual(c.expect))
  }
  for (const c of doc.policy) {
    it(`verifyPolicy: ${c.name}`, () => expect(verifyPolicy(c.plan)).toEqual(c.expect))
  }
})

describe('spec/vectors/migrate/backfill.json', () => {
  interface Case {
    name: string
    job: { batchSize: number }
    config: BackfillConfig
    signals: BackfillSignals
    expect: unknown
  }
  for (const c of vectors<{ cases: Case[] }>('backfill').cases) {
    it(c.name, () => expect(nextBatch(c.job, c.config, c.signals)).toEqual(c.expect))
  }
})

describe('spec/vectors/migrate/compare.json', () => {
  interface Case {
    name: string
    expected: unknown
    actual: unknown
    rules: CompareRules
    match: boolean
  }
  for (const c of vectors<{ cases: Case[] }>('compare').cases) {
    it(c.name, () => {
      expect(compareValues(c.expected, c.actual, c.rules)).toBe(c.match)
      expect(compareValues(c.actual, c.expected, c.rules)).toBe(c.match)
    })
  }
})
