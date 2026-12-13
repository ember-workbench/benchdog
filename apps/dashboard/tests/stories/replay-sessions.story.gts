import type { PlayContext } from '@jig-ts/harnessed'
import type { ReplaySummary } from '@benchdog-ts/core'

import ReplaySessions from 'benchdog-dashboard/components/replay-sessions'
import { DataGridHarness } from '../harnesses/observe.ts'

const summary = (
  replayId: string,
  sessionId: string,
  pageLoad: number,
  start: string,
  extra: Partial<ReplaySummary> = {},
): ReplaySummary => ({
  replayId,
  start,
  end: new Date(Date.parse(start) + 60_000).toISOString(),
  chunks: 12,
  sessionId,
  userId: 'user:1042',
  anonymousId: '',
  pageLoad,
  entryUrl: `https://shop.example/page-${pageLoad}`,
  device: 'Chrome 131 · macOS',
  userAgent: '',
  release: '2026.12.4',
  activeMs: 30_000,
  errors: 0,
  failedRequests: 0,
  rageClicks: 0,
  deadClicks: 0,
  consoleErrors: 0,
  ...extra,
})

const replays = [
  summary('replay-product', 's-81c2', 1, '2026-12-04T15:17:31.000Z'),
  summary('replay-checkout', 's-81c2', 2, '2026-12-04T15:19:31.000Z', { errors: 1, rageClicks: 1 }),
  summary('replay-orders', 's-81c2', 3, '2026-12-04T15:21:31.000Z'),
  summary('replay-other', 's-90aa', 1, '2026-12-04T14:00:00.000Z', { userId: 'user:7' }),
]

// FR-14: one row for each session; a session with more than one page load opens.
export const story = {
  name: 'Observe/Replay sessions',
  parameters: { order: 13 },
  harness: DataGridHarness,
  play: async ({ env }: PlayContext<DataGridHarness>) => {
    const grid = DataGridHarness.named(env, 'Replays', [], 'treegrid')
    await grid.rowCount().should.equal(2)
    await grid.column('signals').should.eql(['1 error 1 rage click', ''])
    await grid.cell(0, 'play').toggleGroup()
    await grid.rowCount().should.equal(5)
  },
}

export const template = <template><ReplaySessions @replays={{replays}} /></template>
