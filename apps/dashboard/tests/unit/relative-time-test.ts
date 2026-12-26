import { module, test } from 'qunit'

import { relativeWords, relativeTime } from 'benchdog-dashboard/relative-time'

const NOW = Date.parse('2026-12-07T14:00:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const MIN = 60_000

// The console workspace PRD, FR-13: lists and inspectors show relative times.
module('Unit | relative time', function () {
  test('gives the age of a time in the largest unit that fits', function (assert) {
    assert.strictEqual(relativeTime(ago(20_000), NOW), 'now')
    assert.strictEqual(relativeTime(ago(2 * MIN), NOW), '2 min')
    assert.strictEqual(relativeTime(ago(59 * MIN), NOW), '59 min')
    assert.strictEqual(relativeTime(ago(3 * 60 * MIN), NOW), '3 h')
    assert.strictEqual(relativeTime(ago(5 * 24 * 60 * MIN), NOW), '5 d')
    assert.strictEqual(relativeTime(ago(21 * 24 * 60 * MIN), NOW), '3 w')
    assert.strictEqual(relativeTime(ago(74 * 24 * 60 * MIN), NOW), '74 d')
    assert.strictEqual(relativeTime(ago(400 * 24 * 60 * MIN), NOW), '2025-11-02')
  })

  test('a time in the future (clock skew) is now, and no time is an empty string', function (assert) {
    assert.strictEqual(relativeTime(ago(-5 * MIN), NOW), 'now')
    assert.strictEqual(relativeTime('not a time', NOW), '')
    assert.strictEqual(relativeTime(null, NOW), '')
  })

  test('gives the age in words', function (assert) {
    assert.strictEqual(relativeWords(ago(20_000), NOW), 'now')
    assert.strictEqual(relativeWords(ago(18 * MIN), NOW), '18 min ago')
    assert.strictEqual(relativeWords(ago(60 * MIN), NOW), '1 hour ago')
    assert.strictEqual(relativeWords(ago(5 * 24 * 60 * MIN), NOW), '5 days ago')
    assert.strictEqual(relativeWords(ago(7 * 24 * 60 * MIN), NOW), '1 week ago')
    assert.strictEqual(relativeWords(ago(400 * 24 * 60 * MIN), NOW), '2025-11-02')
    assert.strictEqual(relativeWords(null, NOW), '')
  })
})
