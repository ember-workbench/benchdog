import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { click, currentURL, visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import { auditA11y, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { DashboardPageHarness } from '../harnesses/observe.ts'
import { ListInspectorHarness } from '../harnesses/inspector.ts'
import { ingestHeroSession } from '../replay-fixture.ts'

const page = () => new DashboardPageHarness(ember())
const inspector = () => new ListInspectorHarness()

const A = 'a'.repeat(64)
/** Two times on whole seconds, so that the text of each time is known. */
const NEWER = Math.floor((Date.now() - 60_000) / 1000) * 1000
const OLDER = NEWER - 3_600_000
const text = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ')
/** The id of an event in the URL: the digits of its time, which the API gives in ns. */
const id = (ms: number) => `${new Date(ms).toISOString().replace(/\D/g, '')}000000`

/** Two events of issue A: the newer in release 1.2, the older in release 1.1. */
function seedEvents(backend: Backend) {
  const error = (ms: number) => ({
    timeUnixNano: `${BigInt(ms) * 1_000_000n}`,
    severityText: 'ERROR',
    severityNumber: 17,
    attributes: [
      { key: 'exception.type', value: { stringValue: 'TypeError' } },
      { key: 'exception.message', value: { stringValue: 'No user' } },
      { key: 'benchdog.fingerprint', value: { stringValue: A } },
    ],
  })
  // The release is `service.version` of the resource.
  const logs = (ms: number, release: string) => ({
    resource: {
      attributes: [
        { key: 'deployment.environment.name', value: { stringValue: 'development' } },
        { key: 'service.name', value: { stringValue: 'shop-web' } },
        { key: 'service.version', value: { stringValue: release } },
      ],
    },
    scopeLogs: [{ logRecords: [error(ms)] }],
  })
  backend.observe.ingestLogs({ resourceLogs: [logs(OLDER, '1.1'), logs(NEWER, '1.2')] })
}

async function seedMaps(backend: Backend) {
  for (const [release, file] of [
    ['1.4.1', 'assets/app-1.js'],
    ['1.4.2', 'assets/app-2.js'],
  ] as const) {
    await backend.observe.putSourceMap('development', {
      release,
      file,
      map: JSON.stringify({ version: 3, sources: [], names: [], mappings: '' }),
      uploadedAt: new Date().toISOString(),
    })
  }
}

/** Two sessions of one page load: `r-0` of user:0 and `r-1` of user:1. */
function seedSessions(backend: Backend) {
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
            logRecords: [0, 1].map(i => ({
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
                'benchdog.replay.errors': i === 1 ? '1' : '0',
              }).map(([key, value]) => ({ key, value: { stringValue: value } })),
            })),
          },
        ],
      },
    ],
  })
}

/** Clicks the link `name` in the list (the centre pane). */
async function clickInList(name: string) {
  const link = [...document.querySelectorAll<HTMLElement>('.bd-list-inspector-content a')].find(
    a => a.textContent?.replace(/\s+/g, ' ').trim() === name,
  )
  if (!link) throw new Error(`No "${name}" in the list`)
  await click(link)
}

// The console workspace PRD (2026-12-07), WI-4: the issue page, Releases and Replays.
module('Acceptance | console workspace WI-4', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('the issue page shows the newest event in the inspector, and a click selects another', async function (assert) {
    seedEvents(backend())
    await visit(`/issues/${A}`)
    await page().heading().should.equal('TypeError No user')
    await inspector().isOpen().should.be.true()
    await inspector().label().should.equal('Error event')
    await inspector()
      .title()
      .should.equal(`Event ${text(NEWER)}`)
    await inspector().textOf('event-meta').should.contain('release 1.2')

    await clickInList(text(OLDER))
    assert.strictEqual(currentURL(), `/issues/${A}?sel=${id(OLDER)}`)
    await inspector()
      .title()
      .should.equal(`Event ${text(OLDER)}`)
    await inspector().textOf('event-meta').should.contain('release 1.1')
    await auditA11y(assert)

    await visit(`/issues/${A}?sel=${id(OLDER)}`)
    await inspector()
      .title()
      .should.equal(`Event ${text(OLDER)}`)
    await inspector().press('K')
    await inspector()
      .title()
      .should.equal(`Event ${text(NEWER)}`)
  })

  test('Esc closes the event of the issue page, and the pane stays closed', async function (assert) {
    seedEvents(backend())
    await visit(`/issues/${A}`)
    await inspector().press('Escape')
    await inspector().isOpen().should.be.false()
    assert.strictEqual(currentURL(), `/issues/${A}`)
    await page().textOf('issue-summary').should.contain('2 events')
  })

  test('Releases: a click on a release shows its source maps and the upload form', async function (assert) {
    await seedMaps(backend())
    await visit('/releases')
    await inspector().isOpen().should.be.false()
    await clickInList('1.4.2')
    assert.strictEqual(currentURL(), '/releases?sel=1.4.2')
    await inspector().label().should.equal('Release')
    await inspector().title().should.equal('Release 1.4.2')
    await inspector().textOf('release-files').should.equal('assets/app-2.js')
    // The form is in the Upload tab (console WI-11).
    await inspector().selectTab('Upload')
    const release = document.querySelector<HTMLInputElement>(
      '[data-jn-inspector-pane] [data-test-source-map-form] input',
    )
    assert.strictEqual(release?.value, '1.4.2', 'the form has the release')
    await auditA11y(assert)

    await visit('/releases?sel=1.4.1')
    await inspector().title().should.equal('Release 1.4.1')
  })

  test('Releases: "Upload a source map" opens the empty form in the inspector', async function (assert) {
    await visit('/releases')
    await clickInList('Upload a source map')
    assert.strictEqual(currentURL(), '/releases?sel=new')
    await inspector().title().should.equal('Upload a source map')
    await page().sourceMapForm().fill('Release', '1.4.2')
    await page().sourceMapForm().fill('File', 'assets/app.js')
    await page().sourceMapForm().fill('Source map', '{"version":3,"mappings":""}')
    await page().sourceMapForm().fill('Reason', 'Release 1.4.2')
    await page().sourceMapForm().submit()
    assert.strictEqual(currentURL(), '/releases?sel=1.4.2')
    await inspector().title().should.equal('Release 1.4.2')
  })

  test('Replays: a click on a session shows it in the inspector, with a link to the replay', async function (assert) {
    seedSessions(backend())
    await visit('/replays')
    await inspector().isOpen().should.be.false()
    await clickInList('user:1')
    assert.strictEqual(currentURL(), '/replays?sel=r-1')
    await inspector().label().should.equal('Replay')
    await inspector().title().should.equal('Replay of user:1')
    await inspector().textOf('replay-signals').should.equal('1 error')
    await auditA11y(assert)

    await visit('/replays?sel=r-0')
    await inspector().title().should.equal('Replay of user:0')
    await inspector().clickInPane('Play')
    assert.strictEqual(currentURL(), '/replays/r-0')
  })

  test('Replays: a session of 3 page loads lists them, and links to its errors and requests', async function (assert) {
    ingestHeroSession(backend().observe)
    await visit('/replays?sel=s-81c2')
    await inspector().title().should.equal('Session of user:1042')
    await inspector()
      .textOf('page-loads')
      .should.match(/^Page load 1 \/products\/oak-desk .*Page load 2 .*Page load 3 /)
    await inspector().clickInPane('Open the errors')
    assert.strictEqual(currentURL(), '/replays/replay-product?tab=errors')

    await visit('/replays?sel=s-81c2')
    await inspector().clickInPane('Page load 2')
    assert.strictEqual(currentURL(), '/replays/replay-checkout')

    await visit('/replays?sel=s-81c2')
    await inspector().press('Enter')
    assert.strictEqual(currentURL(), '/replays/replay-product')
  })
})
