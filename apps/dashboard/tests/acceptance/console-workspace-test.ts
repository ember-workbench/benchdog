import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { currentURL, triggerKeyEvent, visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import { auditA11y, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { DashboardPageHarness } from '../harnesses/observe.ts'
import { CommandMenuHarness, ListInspectorHarness } from '../harnesses/inspector.ts'

const page = () => new DashboardPageHarness(ember())
const inspector = () => new ListInspectorHarness()
const menu = () => new CommandMenuHarness()

const A = 'a'.repeat(64)
const B = 'b'.repeat(64)

/** Two issues in development: A (TypeError No user) is the newest, then B (RangeError Bad page). */
function seedIssues(backend: Backend) {
  const at = (msAgo: number) => `${BigInt(Date.now() - msAgo) * 1_000_000n}`
  const error = (fingerprint: string, type: string, message: string, msAgo: number) => ({
    timeUnixNano: at(msAgo),
    severityText: 'ERROR',
    severityNumber: 17,
    attributes: [
      { key: 'exception.type', value: { stringValue: type } },
      { key: 'exception.message', value: { stringValue: message } },
      { key: 'benchdog.fingerprint', value: { stringValue: fingerprint } },
    ],
  })
  backend.observe.ingestLogs({
    resourceLogs: [
      {
        resource: {
          attributes: [
            { key: 'deployment.environment.name', value: { stringValue: 'development' } },
            { key: 'service.name', value: { stringValue: 'shop-web' } },
            { key: 'service.version', value: { stringValue: '1.1' } },
          ],
        },
        scopeLogs: [
          {
            logRecords: [
              error(A, 'TypeError', 'No user', 60_000),
              error(B, 'RangeError', 'Bad page', 120_000),
            ],
          },
        ],
      },
    ],
  })
}

// The console workspace PRD (2026-12-07), WI-1: the list and its inspector, the command menu, F6.
module('Acceptance | console workspace', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('FR-1, FR-2: a click on a row shows it in the inspector, and the URL keeps it', async function (assert) {
    seedIssues(backend())
    await visit('/issues')
    await inspector().isOpen().should.be.false()

    await page().issues().select('TypeError')
    await inspector().isOpen().should.be.true()
    await inspector().label().should.equal('Issue')
    await inspector().title().should.equal('TypeError No user')
    await inspector().listShows().should.be.true()
    assert.strictEqual(currentURL(), `/issues?sel=${A}`)
    await auditA11y(assert)

    await visit(`/issues?sel=${B}`)
    await inspector().title().should.equal('RangeError Bad page')
  })

  test('FR-3: Esc closes the inspector, J and K move, and Enter opens the full page', async function (assert) {
    seedIssues(backend())
    await visit(`/issues?sel=${A}`)
    await inspector().press('J')
    await inspector().title().should.equal('RangeError Bad page')
    await inspector().press('K')
    await inspector().title().should.equal('TypeError No user')

    await inspector().press('Escape')
    await inspector().isOpen().should.be.false()
    assert.strictEqual(currentURL(), '/issues')

    await visit(`/issues?sel=${A}`)
    await inspector().press('Enter')
    assert.strictEqual(currentURL(), `/issues/${A}`)
  })

  test('FR-3: the open link of the pane goes to the full page', async function (assert) {
    seedIssues(backend())
    await visit(`/issues?sel=${B}`)
    await inspector().clickInPane('Open the issue page')
    assert.strictEqual(currentURL(), `/issues/${B}`)
    await page().heading().should.equal('RangeError Bad page')
  })

  test('FR-4: ⌘K goes to a page, a flag or an issue', async function (assert) {
    seedIssues(backend())
    await backend().seed('development', { key: 'new-checkout' })
    await visit('/')
    await menu().open()
    await menu().isOpen().should.be.true()
    await menu().search('trac')
    await menu().items().should.eql(['Pages: Traces'])
    await menu().choose()
    assert.strictEqual(currentURL(), '/traces')

    await menu().open(false)
    await menu().search('new-check')
    await menu().items().should.eql(['Flags: new-checkout'])
    await menu().choose()
    assert.strictEqual(currentURL(), '/flags/new-checkout')

    await menu().open()
    await menu().search('Bad page')
    await menu().items().should.eql(['Issues: RangeError Bad page'])
    await menu().choose()
    assert.strictEqual(currentURL(), `/issues?sel=${B}`)
  })

  test('NFR-1: F6 moves the focus from the nav to the list to the inspector', async function (assert) {
    seedIssues(backend())
    await visit(`/issues?sel=${A}`)
    const pane = () => document.querySelector('[data-test-jn="inspector"] [data-jn-inspector-pane]')
    const nav = () => document.querySelector('[data-test-jn="app-shell"] [data-sidebar="sidebar"]')
    const main = () => document.querySelector('[data-test-jn="app-shell"] main')

    ;(document.querySelector('[data-test-nav-issues]') as HTMLElement).focus()
    await triggerKeyEvent(document.activeElement!, 'keydown', 'F6')
    assert.true(main()!.contains(document.activeElement), 'F6 goes to the list')
    assert.false(pane()!.contains(document.activeElement), 'the list, not the pane')
    await triggerKeyEvent(document.activeElement!, 'keydown', 'F6')
    assert.true(pane()!.contains(document.activeElement), 'F6 goes to the inspector')
    await triggerKeyEvent(document.activeElement!, 'keydown', 'F6')
    assert.true(nav()!.contains(document.activeElement), 'F6 goes back to the nav')
    await triggerKeyEvent(document.activeElement!, 'keydown', 'F6', { shiftKey: true })
    assert.true(pane()!.contains(document.activeElement), 'Shift+F6 goes back')
  })
})
