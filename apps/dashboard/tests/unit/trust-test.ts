import { module, test } from 'qunit'
import type { AuditEntry } from '@benchdog-ts/core'

import { auditCsv, auditDiff, auditKind, consentRows } from 'benchdog-dashboard/trust'

const entry = (over: Partial<AuditEntry>): AuditEntry => ({
  seq: 1,
  at: '2026-12-07T14:02:11.000Z',
  environment: 'production',
  action: 'flag.update',
  actor: { id: 'u1', name: 'ana.ruiz' },
  source: 'dashboard',
  prevHash: '0',
  hash: '1',
  ...over,
})

// WI-14 of the console workspace PRD: the helpers of the TRUST pages.
module('Unit | trust', function () {
  test('auditKind gives the kind of an action, for the chips of the audit log', function (assert) {
    assert.strictEqual(auditKind('flag.update'), 'flag')
    assert.strictEqual(auditKind('approval.approve'), 'approval')
    assert.strictEqual(auditKind('schedule.apply'), 'schedule')
  })

  test('auditDiff shows each top-level key that changed, before and after', function (assert) {
    assert.deepEqual(
      auditDiff(
        { enabled: false, rollout: 25, name: 'x' },
        { enabled: true, rollout: 50, name: 'x', tags: ['a'] },
      ),
      [
        { sign: '-', text: 'enabled: false' },
        { sign: '+', text: 'enabled: true' },
        { sign: '-', text: 'rollout: 25' },
        { sign: '+', text: 'rollout: 50' },
        { sign: '+', text: 'tags: ["a"]' },
      ],
    )
    assert.deepEqual(auditDiff(null, { key: 'a' }), [{ sign: '+', text: 'key: "a"' }])
    assert.deepEqual(auditDiff({ key: 'a' }, undefined), [{ sign: '-', text: 'key: "a"' }])
  })

  test('auditCsv writes the rows in view, with quotes where a cell needs them', function (assert) {
    const csv = auditCsv([
      entry({ seq: 2, flag: 'new-checkout', reason: 'Step to 50%, "now"' }),
      entry({ seq: 1, segment: 'beta', actor: { id: 'u2' }, reason: undefined }),
    ])
    assert.strictEqual(
      csv,
      [
        'seq,at,actor,action,object,reason,source',
        '2,2026-12-07T14:02:11.000Z,ana.ruiz,flag.update,new-checkout,"Step to 50%, ""now""",dashboard',
        '1,2026-12-07T14:02:11.000Z,u2,flag.update,beta,,dashboard',
      ].join('\n') + '\n',
    )
  })

  test('auditCsv puts a quote mark before a text that a spreadsheet reads as a formula', function (assert) {
    const head = 'seq,at,actor,action,object,reason,source\n'
    const row = (reason: string) => auditCsv([entry({ flag: 'a', reason })]).slice(head.length)
    const line = (cell: string) =>
      `1,2026-12-07T14:02:11.000Z,ana.ruiz,flag.update,a,${cell},dashboard\n`
    assert.strictEqual(
      row('=HYPERLINK("https://evil.example","Open")'),
      line(`"'=HYPERLINK(""https://evil.example"",""Open"")"`),
    )
    for (const text of ['=1', '+1', '-1', '@A1', '\t=1']) {
      assert.strictEqual(row(text), line(`'${text}`))
    }
    assert.strictEqual(row('\r=1'), line(`"'\r=1"`))
    assert.strictEqual(row('a\r=1'), line(`"a\r=1"`), 'a carriage return does not start a new row')
    assert.strictEqual(row('50% - done'), line('50% - done'))
  })

  test('consentRows says what each choice of the banner lets through, from the core', function (assert) {
    assert.deepEqual(consentRows(), [
      { choice: 'Accept all', events: 'Yes', replay: 'Yes', errors: 'Yes', traces: 'Yes' },
      {
        choice: 'Refuse all',
        events: 'No',
        replay: 'No',
        errors: 'Yes, without user id',
        traces: 'No',
      },
    ])
  })
})
