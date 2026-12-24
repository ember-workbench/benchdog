import { describe, expect, it } from 'vitest'

import {
  MemoryMetricStore,
  MemoryStore,
  checkGuard,
  codeHost,
  evaluate,
  observeAuditEntry,
  writeRolloutStep,
} from '../src/index.js'
import type { AuditInput, Expression, Flag, FlagSet, Guard, ObserveConfig } from '../src/index.js'

const who: AuditInput = { actor: { id: 'user:1' }, source: 'api' }
const set = (flag: Omit<Flag, 'key'>, rest: Partial<FlagSet> = {}): FlagSet => ({
  flags: { f: { key: 'f', ...flag } },
  ...rest,
})
const matches = (expression: unknown, rest: Partial<FlagSet> = {}, attributes = {}) =>
  evaluate(
    set({ gates: { expression: expression as Expression } }, rest),
    'f',
    { actor: { id: 'user:1', attributes } },
    false,
  ).value

// `constructor` agrees with the pattern of a flag key.
describe('a name that only Object.prototype gives', () => {
  it('is not a flag', () => {
    expect(evaluate(set({}), 'constructor', {}, true)).toMatchObject({
      value: true,
      errorCode: 'FLAG_NOT_FOUND',
    })
  })

  it('is a flag when the set has it', () => {
    const flags = { constructor: { key: 'constructor', gates: { boolean: true } } }
    expect(evaluate({ flags } as unknown as FlagSet, 'constructor', {}, false).value).toBe(true)
  })

  it('is not a prerequisite that passes', () => {
    const flag = {
      gates: { boolean: true },
      prerequisites: [{ flag: 'constructor', variation: 'off' }],
    }
    expect(evaluate(set(flag), 'f', {}, false)).toMatchObject({
      value: false,
      reason: 'PREREQUISITE_FAILED',
    })
  })

  it('is not a group', () => {
    const run = () =>
      evaluate(set({ gates: { groups: ['__proto__'] } }), 'f', { actor: { id: 'a' } }, false, {
        groups: {},
      })
    expect(run().value).toBe(false)
  })

  it('is not a function of an expression, a segment or an attribute', () => {
    expect(matches({ constructor: ['x'] })).toBe(false)
    expect(matches({ Segment: 'constructor' }, { segments: {} })).toBe(false)
    expect(matches({ Property: 'constructor' })).toBe(false)
    expect(matches({ Property: 'constructor' }, {}, { constructor: 'yes' })).toBe(true)
  })

  it('still reads an attribute that a class gives', () => {
    class User {
      get plan() {
        return 'pro'
      }
    }
    expect(matches({ Equal: [{ Property: 'plan' }, 'pro'] }, {}, new User())).toBe(true)
  })

  it('makes a flag and a segment in the store, and refuses to delete one that is not there', async () => {
    const store = new MemoryStore()
    const key = 'constructor'
    await expect(store.write('p', { kind: 'deleteFlag', key }, who)).rejects.toThrow('No flag')
    await expect(store.write('p', { kind: 'deleteSegment', name: key }, who)).rejects.toThrow(
      'No segment',
    )
    const flag = await store.write('p', { kind: 'putFlag', flag: { key } }, who)
    expect(flag).toMatchObject({ action: 'flag.create', before: null })
    const segment = await store.write('p', { kind: 'putSegment', name: key, expression: true }, who)
    expect(segment).toMatchObject({ action: 'segment.create', before: null })
  })

  it('is not a flag for a rollout step', async () => {
    const flag = { key: 'constructor', gates: { boolean: true } }
    const entry = await writeRolloutStep(new MemoryStore(), 'p', flag, who)
    expect(entry.action).toBe('flag.create')
  })

  it('has totals of its own in the metric store and in a guard', async () => {
    const store = new MemoryMetricStore()
    const at = '2026-01-01T00:00:00Z'
    const sample = { flag: 'f', metric: 'm', variation: 'constructor', at, count: 2, sum: 4 }
    await store.record('p', [sample])
    const query = { flag: 'f', metric: 'm', from: at, to: '2026-01-02T00:00:00Z' }
    const totals = await store.totals('p', query)
    expect(Object.entries(totals)).toEqual([['constructor', { count: 2, sum: 4 }]])
    const guard = { control: 'constructor', minCount: 1, maxIncrease: 0 } as Guard
    expect(checkGuard(guard, {}).control.count).toBe(0)
  })

  it('has no active alert signals', () => {
    const config = { alerts: { rules: [], channels: [], active: {} } } as unknown as ObserveConfig
    const change = {
      kind: 'alertState' as const,
      rule: 'constructor',
      active: [],
      fired: [],
    }
    expect(observeAuditEntry('p', config, change, who, 1, 0).before).toEqual([])
  })

  it('is not a repository host', () => {
    expect(codeHost('https://constructor/a/b')).toBeNull()
  })
})
