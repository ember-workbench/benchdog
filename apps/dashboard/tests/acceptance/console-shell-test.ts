import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { currentURL, visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import { auditA11y, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { DashboardShellHarness } from '../harnesses/shell.ts'
import { CommandMenuHarness, ListInspectorHarness } from '../harnesses/inspector.ts'
import { DashboardPageHarness } from '../harnesses/observe.ts'
import { WorkspaceHarness } from '../harnesses/workspace.ts'

const shell = () => new DashboardShellHarness()
const page = () => new WorkspaceHarness()
const inspector = () => new ListInspectorHarness()
const rows = () => new DashboardPageHarness(ember()).issues()

const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
const C = 'c'.repeat(64)

/** Three issues in development: A (TypeError) 2 minutes ago, B (RangeError) 3 hours ago, C 5 days ago. */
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
              error(A, 'TypeError', 'No user', 2 * 60_000 + 5_000),
              error(B, 'RangeError', 'Bad page', 3 * 3_600_000 + 5_000),
              error(C, 'SyntaxError', 'Bad JSON', 5 * 86_400_000 + 5_000),
            ],
          },
        ],
      },
    ],
  })
}

/** Four flags in development: a 50% rollout, one on for everyone, one killed and one off. */
async function seedFlags(backend: Backend) {
  await backend.seed('development', { key: 'new-checkout', gates: { percentageOfActors: 50 } })
  await backend.seed('development', { key: 'dark-mode', gates: { boolean: true } })
  await backend.seed('development', { key: 'legacy-export', enabled: false })
  await backend.seed('development', { key: 'bulk-import' })
}

// The console workspace PRD (2026-12-07), WI-9: the shell and the inspector of the canvas.
module('Acceptance | console shell', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('FR-10: the live banner is a solid bar across the shell, with the line of the environment', async function (assert) {
    await visit('/')
    await shell().selectEnvironment('regulated')
    await shell().liveBanner().should.equal('regulated Protected. Changes go to Approvals first.')
    await shell().bannerSpansShell().should.be.true()
    await auditA11y(assert)
    await shell().selectEnvironment('production')
    await shell().liveBanner().should.equal('production Live. Changes reach users at once.')
    await shell().selectEnvironment('development')
    await shell().liveBanner().should.equal('')
  })

  test('FR-10: the environment and "Go to or run…" are at the top of the sidebar', async function () {
    await visit('/')
    await shell().top().should.eql(['environment', 'search'])
    await shell().foot().should.eql(['user'])
    await shell().pressKey('E')
    await shell().environmentHasFocus().should.be.true()
    await shell().openCommandField()
    await new CommandMenuHarness().isOpen().should.be.true()
  })

  test('FR-10: the saved views of the current page show under its link, with counts', async function (assert) {
    seedIssues(backend())
    await seedFlags(backend())
    await visit('/')
    await shell().views().should.eql(['Rolling out 1', 'Stale 0'])
    await visit('/issues')
    await shell().views().should.eql(['Regressed 0'])
    await visit('/')
    await shell().openView('Rolling out')
    assert.strictEqual(currentURL(), '/?chip=rolling')
    await page().chips().should.include('[Rolling out 1]')
  })

  test('FR-10: each list page has a one-line toolbar with its title', async function () {
    await seedFlags(backend())
    await visit('/')
    await page().toolbarTitle().should.equal('Flags')
    await page().toolbarSub().should.equal('· 4 in development')
    await page().toolbarActions().should.eql(['New flag'])
    seedIssues(backend())
    await visit('/issues')
    await page().toolbarTitle().should.equal('Issues')
    await page().toolbarSub().should.equal('· last 14 days')
    await page().toolbarActions().should.eql(['Releases and source maps'])
  })

  test('FR-10: the list fills the width, and the footer shows the keys', async function (assert) {
    seedIssues(backend())
    await visit('/issues')
    await page().listInset().should.equal(0)
    await page().keyHints().should.equal('J K move · ↵ open · Esc close inspector')
    await visit(`/issues?sel=${A}`)
    await page().listInset().should.equal(0)
    await auditA11y(assert)
  })

  test('FR-12: on Issues the chips filter in the browser, and the URL keeps the chip', async function (assert) {
    seedIssues(backend())
    await visit('/issues')
    await page().chips().should.eql(['Open 3', 'Regressed 0', 'Resolved 0', 'Ignored 0'])
    await page().chip('Open 3')
    assert.strictEqual(currentURL(), '/issues?state=open')
    await page().chips().should.include('[Open 3]')
    await page().type('Range')
    assert.strictEqual(currentURL(), '/issues?q=Range&state=open')
    await rows().rows().should.eql(['Open RangeError Bad page 1 — None found <time> 1.1'])
    await page().chip('Open 3')
    assert.strictEqual(currentURL(), '/issues?q=Range')
    await auditA11y(assert)
  })

  test('FR-12: on Flags the chips filter the rows', async function (assert) {
    await seedFlags(backend())
    await visit('/')
    await page()
      .chips()
      .should.eql(['[All 4]', 'Rolling out 1', 'Targeted 0', 'On 1', 'Off 2', 'Stale 0'])
    await page().chip('Off 2')
    assert.strictEqual(currentURL(), '/?chip=off')
    assert.deepEqual(
      [...document.querySelectorAll('[data-test-flag]')].map(row =>
        row.getAttribute('data-test-flag'),
      ),
      ['bulk-import', 'legacy-export'],
    )
    await page().type('legacy')
    assert.deepEqual(
      [...document.querySelectorAll('[data-test-flag]')].map(row =>
        row.getAttribute('data-test-flag'),
      ),
      ['legacy-export'],
    )
  })

  test('FR-11: the inspector header has the badge, the title, the icons and the tabs', async function (assert) {
    seedIssues(backend())
    await visit(`/issues?sel=${A}`)
    await inspector().badge().should.equal('Open')
    await inspector().title().should.equal('TypeError No user')
    await inspector()
      .headerControls()
      .should.eql(['Open as a page', 'Close the inspector', 'Resolve', 'Open the issue page'])
    await inspector().tabs().should.eql(['[Overview]', 'Releases · 1'])
    await inspector().selectTab('Releases · 1')
    assert.strictEqual(currentURL(), `/issues?sel=${A}&tab=releases`)
    await inspector().tabs().should.eql(['Overview', '[Releases · 1]'])
    await inspector()
      .textOf('issue-releases')
      .should.match(/^1\.1 2 min/)
    await auditA11y(assert)
    // J keeps the tab: the link of the next issue has it.
    await inspector().press('J')
    assert.strictEqual(currentURL(), `/issues?sel=${B}&tab=releases`)
  })

  test('FR-11: the open icon opens the full page, and the close icon closes the inspector', async function (assert) {
    seedIssues(backend())
    await visit(`/issues?sel=${A}`)
    await inspector().clickInPane('Close the inspector')
    await inspector().isOpen().should.be.false()
    await visit(`/issues?sel=${A}`)
    await inspector().clickInPane('Open as a page')
    assert.strictEqual(currentURL(), `/issues/${A}`)
  })

  test('FR-13: Issues shows relative times with the full time in the title', async function (assert) {
    seedIssues(backend())
    await visit(`/issues?sel=${A}`)
    const times = [...document.querySelectorAll<HTMLElement>('main [role="gridcell"] time')]
    assert.deepEqual(
      times.map(t => t.textContent),
      ['2 min', '3 h', '5 d'],
    )
    assert.true(
      times.every(t => Boolean(t.getAttribute('title'))),
      'each time has its full time',
    )
    await inspector()
      .textOf('issue-summary')
      .should.match(/Last seen\s*2 min/)
  })
})
