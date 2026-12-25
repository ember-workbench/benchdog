import { describe, expect, it } from 'vitest'

import {
  MemoryStore,
  applyDueSchedules,
  evaluate,
  startScheduler,
  verifyAuditChain,
} from '../src/index.js'
import type { AuditInput, Flag } from '../src/index.js'

const who: AuditInput = { actor: { id: 'joe' }, source: 'dashboard', reason: 'plan the ramp' }
const at = (iso: string) => Date.parse(iso)

const ramp: Flag = {
  key: 'ramp',
  gates: { percentageOfActors: 5 },
  schedule: [
    { at: '2026-01-01T00:00:00Z', set: { gates: { percentageOfActors: 25 } } },
    { at: '2026-02-01T00:00:00Z', set: { gates: { percentageOfActors: 100 } } },
  ],
}

describe('applyDueSchedules', () => {
  it('writes the due steps into the flag and keeps the later ones', async () => {
    const store = new MemoryStore({ clock: () => at('2026-01-15T00:00:00Z') })
    await store.write('production', { kind: 'putFlag', flag: ramp }, who)

    const applied = await applyDueSchedules(store, 'production', at('2026-01-15T00:00:00Z'))

    expect(applied).toEqual(['ramp'])
    const flag = (await store.load('production')).flags.ramp!
    expect(flag.gates).toEqual({ percentageOfActors: 25 })
    expect(flag.schedule).toEqual([ramp.schedule![1]])
    const entry = (await store.auditLog('production')).at(-1)!
    expect([entry.action, entry.source, entry.actor.id]).toEqual([
      'schedule.apply',
      'worker',
      'benchdog:scheduler',
    ])
    expect(await verifyAuditChain(await store.auditLog('production'))).toEqual({ valid: true })
  })

  it('gives the same evaluation before and after the worker runs', async () => {
    const store = new MemoryStore()
    await store.write('production', { kind: 'putFlag', flag: ramp }, who)
    const now = '2026-01-15T00:00:00Z'
    const before = await store.load('production')
    await applyDueSchedules(store, 'production', at(now))
    const after = await store.load('production')
    for (let i = 0; i < 50; i++) {
      const context = { actor: { id: `user:${i}` }, now }
      expect(evaluate(after, 'ramp', context, false).value).toBe(
        evaluate(before, 'ramp', context, false).value,
      )
    }
  })

  it('removes the schedule when the last step is applied', async () => {
    const store = new MemoryStore()
    await store.write('production', { kind: 'putFlag', flag: ramp }, who)
    await applyDueSchedules(store, 'production', at('2026-03-01T00:00:00Z'))
    const flag = (await store.load('production')).flags.ramp!
    expect(flag).toEqual({ key: 'ramp', gates: { percentageOfActors: 100 } })
  })

  it('does nothing when no step is due', async () => {
    const store = new MemoryStore()
    await store.write('production', { kind: 'putFlag', flag: ramp }, who)
    expect(await applyDueSchedules(store, 'production', at('2025-12-01T00:00:00Z'))).toEqual([])
    expect(await store.auditLog('production')).toHaveLength(1)
  })
})

describe('startScheduler', () => {
  it('goes on to the next environment when one fails, and reports the error', async () => {
    const store = new MemoryStore()
    await store.write('production', { kind: 'putFlag', flag: ramp }, who)
    const load = store.load.bind(store)
    store.load = async environment => {
      if (environment === 'broken') throw new Error('store down')
      return load(environment)
    }
    const errors: unknown[] = []
    const stop = startScheduler({
      store,
      environments: ['broken', 'production'],
      clock: () => at('2026-01-15T00:00:00Z'),
      onError: error => errors.push(error),
    })
    await new Promise(resolve => setTimeout(resolve, 10))
    stop()
    expect(errors).toEqual([new Error('store down')])
    expect((await store.auditLog('production')).at(-1)!.action).toBe('schedule.apply')
  })
})
