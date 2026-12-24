import { describe, expect, it } from 'vitest'

import { MemoryApprovalStore } from '../src/index.js'
import type { Approval } from '../src/index.js'

const request: Approval = {
  id: 'a1',
  environment: 'production',
  state: 'pending',
  requestedBy: 'eve',
  requestedAt: '2026-12-01T00:00:00.000Z',
  reason: 'Staging is clean',
  decidedBy: null,
  change: { kind: 'deleteFlag', key: 'a' },
}

// Console API data PRD, DEC-7: the store keeps the time of the decision.
describe('MemoryApprovalStore', () => {
  it('keeps the decision time, and decides a request once', async () => {
    const store = new MemoryApprovalStore()
    await store.create(request)
    const decision = {
      state: 'rejected' as const,
      decidedBy: 'amy',
      decisionReason: 'not now',
      decidedAt: '2026-12-01T01:00:00.000Z',
    }
    expect(await store.decide('production', 'a1', decision)).toEqual({ ...request, ...decision })
    expect(await store.decide('production', 'a1', decision)).toBeUndefined()
    expect(await store.list('production', 'rejected')).toEqual([{ ...request, ...decision }])
    expect(await store.list('production', 'pending')).toEqual([])
  })
})
