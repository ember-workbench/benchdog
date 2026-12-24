import { module, test } from 'qunit'
import type { AuditEntry } from '@benchdog-ts/core'

import { demoFetch } from 'benchdog-dashboard/demo'
import { CARD_ERROR_FINGERPRINT } from 'benchdog-dashboard/demo-observe'
import { suspectChanges, suspectIssues } from 'benchdog-dashboard/suspect-changes'

const BASE = 'http://benchdog.demo/api'

const get = async <T>(send: (url: string, init: RequestInit) => Promise<Response>, path: string) =>
  (await (await send(`${BASE}${path}`, { method: 'GET' })).json()) as T

// WI-7 of the console workspace PRD: the demo shows one suspect change with real data.
module('Unit | demo suspect change', function () {
  test('one flag change in staging comes before a new issue', async function (assert) {
    const send = await demoFetch(BASE)
    const { entries } = await get<{ entries: AuditEntry[] }>(send, '/environments/staging/audit')
    const { issues } = await get<{ issues: { fingerprint: string; firstSeen: string }[] }>(
      send,
      '/observe/issues?environment=staging',
    )
    const times = [...entries].sort((a, b) => a.seq - b.seq).map(e => Date.parse(e.at))
    assert.deepEqual(times, [...times].sort(), 'the order of the log is the order of the times')
    const suspects = issues.flatMap(i =>
      suspectChanges(i, entries).map(e => `${e.flag} → ${i.fingerprint}`),
    )
    assert.deepEqual(suspects, [`new-checkout → ${CARD_ERROR_FINGERPRINT}`])
    assert.deepEqual(
      suspectIssues('new-checkout', entries, issues).map(i => i.fingerprint),
      [CARD_ERROR_FINGERPRINT],
    )
  })
})
