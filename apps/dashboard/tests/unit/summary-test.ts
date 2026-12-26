import { module, test } from 'qunit'

import { fromExpression } from 'benchdog-dashboard/expression-model'
import type { Flag } from '@benchdog-ts/core'

import {
  inFlagChip,
  inWords,
  servingNow,
  servingOf,
  shortRules,
  whoGetsIt,
} from 'benchdog-dashboard/summary'

module('Unit | summary', function () {
  test('says who gets a flag, one line for each gate', function (assert) {
    assert.deepEqual(whoGetsIt({ key: 'a', enabled: false, gates: { boolean: true } }), [
      { lead: 'No one', text: 'The flag is not enabled.', muted: true },
    ])
    assert.deepEqual(whoGetsIt({ key: 'a', gates: { boolean: true, actors: ['user:1'] } }), [
      { lead: 'All', text: 'actors: the flag is on for everyone' },
    ])
    assert.deepEqual(whoGetsIt({ key: 'a' }), [
      { lead: 'No one', text: 'No gate is set.', muted: true },
    ])
    assert.deepEqual(whoGetsIt({ key: 'a', gates: { percentageOfActors: 10 } }), [
      { lead: '10%', text: 'of all actors' },
    ])
    assert.deepEqual(
      whoGetsIt({
        key: 'a',
        gates: {
          actors: ['user:1', 'user:2'],
          groups: ['staff'],
          percentageOfActors: 25,
          percentageOfTime: 5,
          expression: { Segment: 'beta' },
        },
        rules: [{ id: 'r', expression: { Segment: 'beta' }, serve: { variation: 'on' } }],
      }),
      [
        { lead: '2', text: 'actors by id' },
        { lead: '1', text: 'group: staff' },
        { lead: '25%', text: 'of all other actors' },
        { lead: '5%', text: 'of all checks' },
        { lead: '+', text: '1 expression gate, 1 rule', muted: true },
      ],
    )
  })

  test('says an expression in plain words', function (assert) {
    const words = (e: Parameters<typeof fromExpression>[0]) => inWords(fromExpression(e))
    assert.strictEqual(words({ Equal: [{ Property: 'plan' }, 'pro'] }), 'plan is pro.')
    assert.strictEqual(
      words({
        All: [
          { Equal: [{ Property: 'plan' }, 'pro'] },
          {
            Any: [
              { Equal: [{ Property: 'country' }, 'CA'] },
              { Equal: [{ Property: 'country' }, 'US'] },
            ],
          },
          { Segment: 'beta-testers' },
          { PercentageOfActors: [{ Property: 'flipper_id' }, 25] },
          { GreaterThanOrEqualTo: [{ Now: [] }, { Time: '2027-01-01T00:00:00Z' }] },
        ],
      }),
      'plan is pro, and country is CA or country is US, and the actor is in beta-testers, for 25% of actors, from 2027-01-01T00:00:00Z.',
    )
    assert.strictEqual(
      words({
        Any: [
          {
            All: [
              { GreaterThan: [{ Property: 'seats' }, 5] },
              { NotEqual: [{ Property: 'eu' }, true] },
            ],
          },
          { PercentageOfActors: [{ Property: 'org_id' }, 10] },
        ],
      }),
      '(seats is more than 5, and eu is not true) or for 10% of actors by org_id.',
    )
    assert.strictEqual(
      words({ Equal: [{ Number: { Property: 'n' } }, 1] }),
      'a JSON expression matches.',
    )
  })

  test('puts each flag in one filter of the Flags page, and a stale flag in one more', function (assert) {
    const chips = (flag: Parameters<typeof inFlagChip>[1], stale = false) =>
      (['rolling', 'targeted', 'on', 'off', 'stale'] as const).filter(chip =>
        inFlagChip(chip, flag, { lastEvaluatedAt: null, lastVariation: null, count: 0, stale }),
      )
    assert.deepEqual(chips({ key: 'a', gates: { percentageOfActors: 50 } }), ['rolling'])
    assert.deepEqual(chips({ key: 'a', gates: { percentageOfActors: 100 } }), ['on'])
    assert.deepEqual(chips({ key: 'a', gates: { boolean: true } }), ['on'])
    assert.deepEqual(chips({ key: 'a', enabled: false, gates: { percentageOfTime: 5 } }), ['off'])
    assert.deepEqual(chips({ key: 'a' }, true), ['off', 'stale'])
    assert.deepEqual(chips({ key: 'a', gates: { actors: ['user:1'] } }), ['targeted'])
    assert.deepEqual(chips({ key: 'a', fallthrough: { variation: 'on' } }), ['on'])
    assert.deepEqual(chips({ key: 'a', fallthrough: { variation: 'off' } }), ['off'])
    assert.deepEqual(chips({ key: 'a', gates: { percentageOfTime: 5 } }), ['rolling'])
    assert.deepEqual(
      chips({ key: 'a', gates: { groups: ['staff'], percentageOfActors: 5 } }),
      ['rolling'],
      'a flag with a share and a name is in one filter',
    )
  })

  test('says what a flag serves, in the words beside the peg', function (assert) {
    const RULE = { id: 'r', expression: { Segment: 'beta' }, serve: { variation: 'on' } }
    const split = (...weights: number[]) => ({
      rollout: weights.map((weight, i) => ({ variation: ['off', 'on', 'bold'][i]!, weight })),
    })
    const cases: [Omit<Flag, 'key'>, string, string][] = [
      [{ enabled: false, gates: { boolean: true } }, 'off 0', 'Nobody, killed'],
      [{}, 'off 0', 'Nobody, nothing is set'],
      [{ gates: { boolean: true } }, 'everyone 100', 'Everyone'],
      [{ gates: { percentageOfActors: 25 } }, 'share 25', '25% of actors'],
      [
        { gates: { percentageOfActors: 25, actors: ['user:1'] } },
        'share 25',
        '25% of actors, plus 1 actor',
      ],
      [{ gates: { percentageOfTime: 5 } }, 'share 5', '5% of checks'],
      [{ fallthrough: split(50, 50), rules: [RULE, RULE] }, 'share 50', '50% split, after 2 rules'],
      [{ fallthrough: split(34, 33, 33) }, 'share 66', '3-way split'],
      [{ gates: { expression: { Segment: 'beta' } } }, 'named 0', '1 expression'],
      [
        {
          gates: {
            actors: ['user:1', 'user:7'],
            groups: ['staff'],
            expression: { Segment: 'beta' },
          },
        },
        'named 0',
        '2 actors, staff, 1 expression',
      ],
    ]
    for (const [flag, peg, text] of cases) {
      const serving = servingOf({ key: 'a', ...flag })
      assert.strictEqual(`${serving.kind} ${serving.share}`, peg, text)
      assert.strictEqual(serving.text, text)
    }
  })

  // WI-10 of the console workspace PRD: the rollout bar and "Serving now" come from the flag only.
  test('gives the share of each variation for the actors that no gate or rule names', function (assert) {
    const shares = (flag: Parameters<typeof servingNow>[0]) =>
      servingNow(flag).map(s => `${s.variation} ${s.weight} ${s.tone}`)
    assert.deepEqual(shares({ key: 'a' }), ['off 100 off'])
    assert.deepEqual(shares({ key: 'a', enabled: false, gates: { boolean: true } }), [
      'off 100 off',
    ])
    assert.deepEqual(shares({ key: 'a', gates: { boolean: true } }), ['on 100 on'])
    assert.deepEqual(shares({ key: 'a', gates: { percentageOfActors: 25 } }), [
      'on 25 on',
      'off 75 off',
    ])
    assert.deepEqual(
      shares({
        key: 'a',
        offVariation: 'classic',
        fallthrough: {
          rollout: [
            { variation: 'classic', weight: 50 },
            { variation: 'simple', weight: 30 },
            { variation: 'bold', weight: 20 },
          ],
        },
      }),
      ['classic 50 off', 'simple 30 on', 'bold 20 alt'],
    )
    assert.deepEqual(shares({ key: 'a', fallthrough: { variation: 'blue' } }), ['blue 100 on'])
  })

  test('writes the gate, the rules and the fallthrough as short lines', function (assert) {
    assert.deepEqual(shortRules({ key: 'a' }), [])
    assert.deepEqual(
      shortRules({
        key: 'a',
        gates: { expression: { Segment: 'beta' } },
        rules: [{ id: 'r', expression: { Segment: 'staff' }, serve: { variation: 'on' } }],
        fallthrough: {
          rollout: [
            { variation: 'on', weight: 50 },
            { variation: 'off', weight: 50 },
          ],
        },
      }),
      [
        'gate: the actor is in beta',
        'if the actor is in staff → on',
        'else rollout on 50%, off 50%',
      ],
    )
  })
})
