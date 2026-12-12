import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import { auditA11y, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { DashboardPageHarness } from '../harnesses/observe.ts'
import { ingestHeroSession } from '../replay-fixture.ts'

const page = () => new DashboardPageHarness(ember())

/** `n` sessions of one page load each in the last days; the first `errors` have an error. */
function ingestSessions(backend: Backend, n: number, errors: number) {
  const now = Date.now()
  backend.observe.ingestLogs({
    resourceLogs: [
      {
        resource: {
          attributes: [
            { key: 'deployment.environment.name', value: { stringValue: 'development' } },
            { key: 'service.name', value: { stringValue: 'shop-web' } },
          ],
        },
        scopeLogs: [
          {
            logRecords: Array.from({ length: n }, (_, i) => ({
              timeUnixNano: `${BigInt(now - (i + 1) * 1_800_000) * 1_000_000n}`,
              eventName: 'benchdog.replay',
              body: { stringValue: '[]' },
              attributes: Object.entries({
                'benchdog.replay.id': `r-${i}`,
                'benchdog.replay.seq': '0',
                'session.id': `s-${i}`,
                'user.id': `user:${i}`,
                'benchdog.replay.page': '1',
                'benchdog.replay.url': `https://shop.example/products/item-${i}`,
                'benchdog.replay.errors': i < errors ? '1' : '0',
              }).map(([key, value]) => ({ key, value: { stringValue: value } })),
            })),
          },
        ],
      },
    ],
  })
}

// Phase 31c, WI-8: the Replays list of the Replay Inspector PRD (FR-14).
module('Acceptance | replays list', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('finds the sessions with an error, and counts them', async function (assert) {
    ingestSessions(backend(), 214, 3)
    await visit('/replays')
    await page().tree('Replays').rowCount().should.equal(214)
    await page().submit('With errors')
    await page().tree('Replays').rowCount().should.equal(3)
    await page().textOf('match-count').should.equal('3 of 214 sessions match')
    await page()
      .url()
      .should.match(/signal=error/)
    await auditA11y(assert)
  })

  test('shows a session of 3 page loads as one row that opens', async function () {
    ingestHeroSession(backend().observe)
    await visit('/replays')
    await page().tableRows('Replays').should.eql([
      // The first page shows its path only, and the start its age (console WI-11).
      '▶ Play user:1042 /products/oak-desk 04:07 3 1 error 1 failed request 1 rage click 1 h Chrome 131 · macOS',
    ])
    await page().tree('Replays').cell(0, 'play').toggleGroup()
    await page().tree('Replays').rowCount().should.equal(4)
    await page().follow('Play page load 2 of user:1042')
    await page().heading().should.equal('Replay of user:1042')
  })

  test('searches the URL of each page load', async function () {
    ingestHeroSession(backend().observe)
    ingestSessions(backend(), 5, 0)
    await visit('/replays')
    await page().fill('Search replays', 'oak-desk')
    await page().tree('Replays').column('person').should.eql(['user:1042'])
  })

  test('says when there are no replays, and links to the guide', async function () {
    await visit('/replays')
    await page()
      .textOf('no-replays')
      .should.equal('No replays in the last 7 days. Read the Replay guide page to record replays.')
  })
})
