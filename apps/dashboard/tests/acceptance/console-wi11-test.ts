import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { currentURL, triggerEvent, visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import { auditA11y, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { DashboardPageHarness } from '../harnesses/observe.ts'
import { ListInspectorHarness } from '../harnesses/inspector.ts'
import { ingestHeroError, ingestHeroSession, ingestOrderTrace } from '../replay-fixture.ts'

const page = () => new DashboardPageHarness(ember())
const inspector = () => new ListInspectorHarness()

const A = 'a'.repeat(64)
/** The fingerprint of the hero error of the replay fixture. */
const HERO = 'f'.repeat(64)
const NEWER = Math.floor((Date.now() - 60_000) / 1000) * 1000
const OLDER = NEWER - 3_600_000
const text = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ')

/** Two events of issue A: the newer in release 1.2, the older in release 1.1. */
function seedEvents(backend: Backend) {
  const error = (ms: number) => ({
    timeUnixNano: `${BigInt(ms) * 1_000_000n}`,
    severityText: 'ERROR',
    severityNumber: 17,
    attributes: [
      { key: 'exception.type', value: { stringValue: 'TypeError' } },
      { key: 'exception.message', value: { stringValue: 'No user' } },
      {
        key: 'exception.stacktrace',
        value: { stringValue: 'TypeError: No user\n    at renderCart (src/cart.ts:10:3)' },
      },
      { key: 'benchdog.breadcrumbs', value: { stringValue: '["click [data-test-pay]"]' } },
      { key: 'benchdog.fingerprint', value: { stringValue: A } },
    ],
  })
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

/** Two sessions of one page load: `r-0` of user:0 (30 min ago) and `r-1` of user:1 (1 h ago). */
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
              timeUnixNano: `${BigInt(now - (i + 1) * 1_800_000 - 60_000) * 1_000_000n}`,
              eventName: 'benchdog.replay',
              body: { stringValue: '[]' },
              attributes: Object.entries({
                'benchdog.replay.id': `r-${i}`,
                'benchdog.replay.seq': '0',
                'session.id': `s-${i}`,
                'user.id': `user:${i}`,
                'benchdog.replay.page': '1',
                'benchdog.replay.url': `https://shop.example/products/item-${i}?ref=mail`,
                'benchdog.replay.errors': i === 1 ? '1' : '0',
              }).map(([key, value]) => ({ key, value: { stringValue: value } })),
            })),
          },
        ],
      },
    ],
  })
}

const map = JSON.stringify({ version: 3, sources: [], names: [], mappings: '' })

const pane = () => document.querySelector<HTMLElement>('[data-jn-inspector-pane]')!

// The console workspace PRD (2026-12-07), WI-11: Issues, Releases and Replays to their boards.
module('Acceptance | console workspace WI-11', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('Issues: the inspector shows the top frame, and Resolve resolves the issue', async function (assert) {
    seedEvents(backend())
    await visit(`/issues?sel=${A}`)
    await inspector().textOf('top-frame').should.contain('src/cart.ts:10')
    await auditA11y(assert)

    await inspector().clickInPane('Resolve')
    await page().fill('Reason', 'Fixed the cart')
    await inspector().clickInPane('Resolve the issue')
    await inspector().badge().should.equal('resolved')
    // With the inspector open, the list is narrow, and Lattice puts only the columns in view in
    // the DOM. Releases is the eighth column, so read the row on the full width of the list.
    await visit('/issues')
    await page()
      .issues()
      .rows()
      .should.eql([`resolved TypeError No user 2 — None found <time> 1.1, 1.2`])
  })

  test('Issue page: the stack takes the width of the inspector, and the State select agrees with the header', async function (assert) {
    seedEvents(backend())
    await visit(`/issues/${A}`)
    await page().textOf('issue-state').should.equal('open')
    await page().valueOf('State').should.equal('open')

    const code = pane().querySelector<HTMLElement>('.bd-issue-code')!
    const stack = code.firstElementChild as HTMLElement
    assert.ok(
      stack.getBoundingClientRect().width >= code.getBoundingClientRect().width * 0.95,
      'the stack trace has the full width; the code links box goes under it',
    )
  })

  test('Issue page: the event has Stack, Breadcrumbs, Trace and Tags tabs, and Previous and Next', async function (assert) {
    seedEvents(backend())
    await visit(`/issues/${A}`)
    await inspector().tabs().should.eql(['[Stack]', 'Breadcrumbs', 'Trace', 'Tags'])
    await inspector().selectTab('Breadcrumbs')
    assert.strictEqual(currentURL(), `/issues/${A}?tab=breadcrumbs`)
    await page().issueEvent().breadcrumbs().should.eql(['click [data-test-pay]'])
    await inspector().selectTab('Tags')
    await inspector().textOf('event-tags').should.contain('service shop-web')
    await inspector().textOf('event-tags').should.contain('release 1.2')
    await auditA11y(assert)

    await inspector().clickInPane('Next event')
    await inspector()
      .title()
      .should.equal(`Event ${text(OLDER)}`)
    await inspector().textOf('event-tags').should.contain('release 1.1')
    await inspector().clickInPane('Previous event')
    await inspector()
      .title()
      .should.equal(`Event ${text(NEWER)}`)
  })

  test('Replays: the path only, the signals, the linked issue and traces, Play and Copy link', async function (assert) {
    const start = ingestHeroSession(backend().observe)
    ingestOrderTrace(backend().observe, start)
    ingestHeroError(backend().observe, start)
    await visit('/replays?sel=s-81c2')
    await page().textOf('entry-path').should.equal('/products/oak-desk')
    await page().textOf('session-signals').should.contain('error')
    await inspector().textOf('replay-linked').should.contain('CardError: Your card was declined.')
    await inspector()
      .textOf('replay-linked')
      .should.match(/\d+ traces?/)
    await auditA11y(assert)

    await inspector().clickInPane('Copy link')
    await inspector().textOf('copied').should.not.equal('')
    await inspector().clickInPane('Play')
    assert.strictEqual(currentURL(), '/replays/replay-product')
  })

  test('Replays: the 1 h range shows only the last hour', async function (assert) {
    seedSessions(backend())
    await visit('/replays?days=1h')
    await page()
      .textOf('page-toolbar-sub')
      .should.equal('· sessions with a replay in the last hour')
    const people = [...document.querySelectorAll('[data-test-person]')].map(e => e.textContent)
    assert.deepEqual(people, ['user:0'])
  })

  test('Replay page: Previous, Play the next page load, the error row, and all the tabs in view', async function (assert) {
    const start = ingestHeroSession(backend().observe)
    ingestHeroError(backend().observe, start)
    await visit('/replays/replay-checkout')
    await page().textOf('previous-page').should.contain('Previous')
    await page().hasText('play-next').should.be.true()
    await page().textOf('activity-error').should.contain('Error')

    const list = document.querySelector<HTMLElement>('[data-test-inspector] [role="tablist"]')!
    const right = list.getBoundingClientRect().right
    for (const tab of list.querySelectorAll<HTMLElement>('[role="tab"]')) {
      assert.ok(tab.getBoundingClientRect().right <= right + 0.5, `${tab.textContent} is in view`)
    }
  })

  test('Releases: the file count, the new issues, the Files and Upload tabs, and a file picker', async function (assert) {
    seedEvents(backend())
    for (const [release, file] of [
      ['1.1', 'assets/app-1.js'],
      ['1.2', 'assets/app-2.js'],
      ['1.2', 'assets/vendor-2.js'],
    ] as const) {
      await backend().observe.putSourceMap('development', {
        release,
        file,
        map,
        uploadedAt: new Date().toISOString(),
      })
    }
    await visit('/releases')
    const cell = (kind: string, release: string) =>
      document.querySelector(`[data-test-release-${kind}-row="${release}"]`)?.textContent?.trim()
    assert.strictEqual(cell('files', '1.2'), '2', 'the file count')
    assert.strictEqual(cell('issues', '1.1'), '1 new', 'the issue is new in 1.1')
    assert.strictEqual(cell('issues', '1.2'), '0 new')

    await visit('/releases?sel=1.2')
    await inspector().tabs().should.eql(['[Files]', 'Upload'])
    await inspector().textOf('release-files').should.equal('assets/app-2.js assets/vendor-2.js')
    await auditA11y(assert)

    await inspector().selectTab('Upload')
    const input = pane().querySelector<HTMLInputElement>('input[type="file"]')!
    await triggerEvent(input, 'change', {
      files: [new File(['{"version":3,"mappings":""}'], 'app-2.js.map')],
    })
    await page().valueOf('Source map').should.equal('{"version":3,"mappings":""}')
  })
})
