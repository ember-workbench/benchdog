import type { PlayContext } from '@jig-ts/harnessed'
import type { AuditEntry } from '@benchdog-ts/core'

import IssueList from 'benchdog-dashboard/components/issue-list'
import type { Issue } from 'benchdog-dashboard/services/api'
import { IssueListHarness } from '../harnesses/observe.ts'

const issue = (print: string, state: Issue['state'], type: string, message: string, count: number, releases: string[], users: number | null): Issue => ({
  fingerprint: print.repeat(64),
  type,
  message,
  count,
  firstSeen: '2026-12-01T09:00:00.000000000Z',
  lastSeen: '2026-12-03T10:15:00.000000000Z',
  releases: releases.map(release => ({ release, firstSeen: '2026-12-01T09:00:00.000000000Z', lastSeen: '2026-12-03T10:15:00.000000000Z' })),
  users,
  state,
  status: null,
})

const issues: Issue[] = [
  issue('a', 'regressed', 'TypeError', "Cannot read properties of undefined (reading 'id')", 42, ['1.4.1', '1.4.2'], 17),
  issue('b', 'open', 'RangeError', 'Invalid page number', 3, ['1.4.2'], null),
  issue('c', 'ignored', 'AbortError', 'The user aborted a request', 118, [], 64),
]

/** A flag change 12 minutes before the first event of issue `a`: its suspect change (FR-7). */
const suspects: Record<string, AuditEntry[]> = {
  ['a'.repeat(64)]: [
    {
      seq: 4,
      at: '2026-12-01T08:48:00.000Z',
      environment: 'staging',
      flag: 'new-checkout',
      action: 'flag.update',
      actor: { id: 'ana' },
      source: 'dashboard',
      prevHash: '',
      hash: '',
    },
  ],
}

export const story = {
  name: 'Observe/Issue list',
  parameters: { order: 5 },
  harness: IssueListHarness,
  play: async ({ env }: PlayContext<IssueListHarness>) => {
    const view = new IssueListHarness(env)
    await view
      .rows()
      .should.eql([
        "regressed TypeError Cannot read properties of undefined (reading 'id') 42 17 new-checkout <time> 1.4.1, 1.4.2",
        'open RangeError Invalid page number 3 — None found <time> 1.4.2',
        'ignored AbortError The user aborted a request 118 64 None found <time>',
      ])
    await view.grid('Issues').sortBy('Events')
    await view.grid('Issues').column('events').should.eql(['3', '42', '118'])
    // The console API data PRD, FR-5: an issue with no identity sorts before 0 users.
    await view.grid('Issues').sortBy('Users')
    await view.grid('Issues').column('users').should.eql(['—', '17', '64'])
  },
}

export const template = <template><IssueList @issues={{issues}} @suspects={{suspects}} /></template>
