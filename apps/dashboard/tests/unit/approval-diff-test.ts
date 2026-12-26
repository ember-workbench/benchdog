import { module, test } from 'qunit'

import { changeDiff, describe, diffLines } from 'benchdog-dashboard/approval-diff'

// WI-10 of the console workspace PRD: the Approvals inspector shows a diff in place of the JSON.
module('Unit | approval diff', function () {
  test('marks the lines that a change removes and adds', function (assert) {
    assert.deepEqual(diffLines(['a', 'b', 'c'], ['a', 'x', 'c', 'd']), [
      { sign: ' ', text: 'a' },
      { sign: '-', text: 'b' },
      { sign: '+', text: 'x' },
      { sign: ' ', text: 'c' },
      { sign: '+', text: 'd' },
    ])
    assert.deepEqual(diffLines([], ['a']), [{ sign: '+', text: 'a' }])
  })

  test('compares a change with the flag or the segment of today', function (assert) {
    const change = {
      kind: 'putFlag',
      flag: { key: 'a', gates: { percentageOfActors: 50 } },
    } as const
    assert.deepEqual(
      changeDiff(change, { flags: { a: { key: 'a', gates: { percentageOfActors: 25 } } } })
        .filter(l => l.sign !== ' ')
        .map(l => `${l.sign}${l.text.trim()}`),
      ['-"percentageOfActors": 25', '+"percentageOfActors": 50'],
    )
    assert.deepEqual(
      changeDiff(
        { kind: 'deleteSegment', name: 'beta' },
        { flags: {}, segments: { beta: true } },
      ).map(l => `${l.sign}${l.text}`),
      ['-true'],
    )
    assert.strictEqual(
      describe({ kind: 'putSegment', name: 'beta', expression: true }),
      'Save the segment beta',
    )
  })

  test('shows a new flag with the key constructor as added lines', assert => {
    const flag = { key: 'constructor' }
    const lines = changeDiff({ kind: 'putFlag', flag }, { flags: {} })
    assert.deepEqual(
      lines.map(l => `${l.sign}${l.text}`),
      ['+{', '+  "key": "constructor"', '+}'],
    )
  })
})
