import { describe, expect, it } from 'vitest'

import { MemoryStore, exposure, verifyAuditChain, writeRolloutStep } from '../src/index.js'
import type { AuditInput, Flag } from '../src/index.js'

const who: AuditInput = { actor: { id: 'joe' }, source: 'dashboard', reason: 'ramp' }

describe('exposure', () => {
  it('gives 0 for no flag and for a flag that is off', () => {
    expect(exposure(null)).toBe(0)
    expect(exposure(undefined)).toBe(0)
    expect(exposure({ key: 'f', enabled: false, gates: { boolean: true } })).toBe(0)
  })

  it('gives 1 for an open boolean gate', () => {
    expect(exposure({ key: 'f', gates: { boolean: true } })).toBe(1)
  })

  it('gives the percentage-of-actors gate as a share', () => {
    expect(exposure({ key: 'f', gates: { percentageOfActors: 25 } })).toBe(0.25)
  })

  it('gives the share of a weighted fallthrough that is not the off variation', () => {
    const flag: Flag = {
      key: 'f',
      offVariation: 'off',
      fallthrough: {
        rollout: [
          { variation: 'on', weight: 30 },
          { variation: 'off', weight: 70 },
        ],
      },
    }
    expect(exposure(flag)).toBeCloseTo(0.3)
    expect(exposure({ key: 'f', fallthrough: { variation: 'on' } })).toBe(1)
    expect(exposure({ key: 'f', fallthrough: { variation: 'off' } })).toBe(0)
  })

  it('takes the larger of the gate and the fallthrough, and ignores named actors', () => {
    const flag: Flag = {
      key: 'f',
      gates: { percentageOfActors: 50, actors: ['user:1'] },
      fallthrough: {
        rollout: [
          { variation: 'on', weight: 1 },
          { variation: 'off', weight: 9 },
        ],
      },
    }
    expect(exposure(flag)).toBe(0.5)
    expect(exposure({ key: 'f', gates: { actors: ['user:1'] } })).toBe(0)
  })

  it('gives 0 for a rollout with no weight, and at most 1', () => {
    expect(exposure({ key: 'f', fallthrough: { rollout: [{ variation: 'on', weight: 0 }] } })).toBe(
      0,
    )
    expect(exposure({ key: 'f', gates: { percentageOfActors: 150 } })).toBe(1)
  })
})

describe('rollout audit entries', () => {
  it('writes rollout.step when a change moves the exposure', async () => {
    const store = new MemoryStore()
    await store.write('production', { kind: 'putFlag', flag: { key: 'f' } }, who)

    const entry = await writeRolloutStep(
      store,
      'production',
      { key: 'f', gates: { percentageOfActors: 10 } },
      who,
    )

    expect(entry.action).toBe('rollout.step')
    expect([exposure(entry.before), exposure(entry.after)]).toEqual([0, 0.1])
  })

  it('writes flag.update when the exposure stays the same', async () => {
    const store = new MemoryStore()
    await store.write('production', { kind: 'putFlag', flag: { key: 'f' } }, who)

    const entry = await writeRolloutStep(store, 'production', { key: 'f', owner: 'kiln' }, who)

    expect(entry.action).toBe('flag.update')
  })

  it('keeps flag.create for a new flag, at any exposure', async () => {
    const store = new MemoryStore()

    const closed = await writeRolloutStep(store, 'production', { key: 'a' }, who)
    const open = await writeRolloutStep(
      store,
      'production',
      { key: 'b', gates: { percentageOfActors: 10 } },
      who,
    )

    expect([closed.action, open.action]).toEqual(['flag.create', 'flag.create'])
  })

  it('keeps the action that the caller gives', async () => {
    const store = new MemoryStore()
    await store.write('staging', { kind: 'putFlag', flag: { key: 'f' } }, who)

    const entry = await writeRolloutStep(
      store,
      'staging',
      { key: 'f', gates: { boolean: true } },
      { ...who, action: 'flag.promote' },
    )

    expect(entry.action).toBe('flag.promote')
  })

  it('keeps rollout.halted and rollout.completed in a valid chain', async () => {
    const store = new MemoryStore()
    const flag: Flag = { key: 'f', gates: { percentageOfActors: 50 } }
    await store.write('production', { kind: 'putFlag', flag }, who)
    await store.write(
      'production',
      { kind: 'putFlag', flag: { ...flag, gates: { percentageOfActors: 0 } } },
      { ...who, action: 'rollout.halted' },
    )
    await store.write(
      'production',
      { kind: 'putFlag', flag: { ...flag, gates: { boolean: true } } },
      { ...who, action: 'rollout.completed' },
    )

    const log = await store.auditLog('production')
    expect(log.map(e => e.action)).toEqual(['flag.create', 'rollout.halted', 'rollout.completed'])
    expect(log.slice(1).map(e => [exposure(e.before), exposure(e.after)])).toEqual([
      [0.5, 0],
      [0, 1],
    ])
    expect(await verifyAuditChain(log)).toEqual({ valid: true })
  })
})
