import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { currentURL, visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import type ApiService from 'benchdog-dashboard/services/api'

import { auditA11y, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { DashboardShellHarness } from '../harnesses/shell.ts'
import { ListInspectorHarness } from '../harnesses/inspector.ts'
import { DashboardPageHarness } from '../harnesses/observe.ts'
import { WorkspaceHarness } from '../harnesses/workspace.ts'

const shell = () => new DashboardShellHarness()
const page = () => new WorkspaceHarness()
const inspector = () => new ListInspectorHarness()
const issues = () => new DashboardPageHarness(ember()).issues()

const A = 'a'.repeat(64)
const UNKNOWN = 'The audit log could not be read.'

/** One issue in development: a TypeError 2 minutes ago. */
function seedIssue(backend: Backend) {
  const attribute = (key: string, value: string) => ({ key, value: { stringValue: value } })
  backend.observe.ingestLogs({
    resourceLogs: [
      {
        resource: {
          attributes: [
            attribute('deployment.environment.name', 'development'),
            attribute('service.name', 'shop-web'),
            attribute('service.version', '1.1'),
          ],
        },
        scopeLogs: [
          {
            logRecords: [
              {
                timeUnixNano: `${BigInt(Date.now() - 120_000) * 1_000_000n}`,
                severityText: 'ERROR',
                severityNumber: 17,
                attributes: [
                  attribute('exception.type', 'TypeError'),
                  attribute('exception.message', 'No user'),
                  attribute('benchdog.fingerprint', A),
                ],
              },
            ],
          },
        ],
      },
    ],
  })
}

/** Makes each request whose path ends with `suffix` fail with a 500. */
function failRequests(owner: { lookup(name: string): unknown }, suffix: string) {
  const api = owner.lookup('service:api') as ApiService
  const send = api.fetch
  api.fetch = (url, init) =>
    new URL(url).pathname.endsWith(suffix)
      ? Promise.resolve(new Response('{"error":"down"}', { status: 500 }))
      : send(url, init)
}

// Console polish (approved 2026-12-09): the Issues grid, the banner line and the Flags audit.
module('Acceptance | console polish', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('Issues: the heads are in capitals and the issue is plain text, as on the board', async function (assert) {
    seedIssue(backend())
    await visit('/issues')
    await page().headStyle().should.equal('uppercase')
    await page().linkLook('TypeError').should.equal('plain')
    // The row still selects the issue.
    await issues().select('TypeError')
    assert.true(currentURL().includes(`sel=${A}`), 'the issue is in the inspector')
    await auditA11y(assert)
  })

  test('the other list grids use the same heads: a Lattice grid and a table', async function () {
    seedIssue(backend())
    await visit('/logs')
    await page().headStyle().should.equal('uppercase')
    await visit('/audit')
    await page().headStyle().should.equal('uppercase')
  })

  test('FR-10: each page has its own line in the banner, from its board', async function () {
    await visit('/')
    await shell().selectEnvironment('regulated')
    await shell().liveBanner().should.equal('regulated Protected. Changes go to Approvals first.')
    await visit('/segments')
    await shell()
      .liveBanner()
      .should.equal('regulated Protected. A save makes a change request in Approvals.')
    await visit('/approvals')
    await shell()
      .liveBanner()
      .should.equal('regulated Protected. Changes here wait for a second person.')
    await visit('/audit')
    await shell().liveBanner().should.equal('regulated Protected environment.')
    await shell().selectEnvironment('production')
    await shell().liveBanner().should.equal('production Live. Changes reach users at once.')
  })

  test('Flags: with no audit log, Changed and History say "Not known"', async function () {
    await backend().seed('development', { key: 'new-checkout', gates: { percentageOfActors: 50 } })
    await backend().seed('development', { key: 'dark-mode', gates: { boolean: true } })
    failRequests(this.owner, '/audit')
    await visit('/?sel=new-checkout&tab=history')
    await page().texts('changed-unknown').should.eql(['Not known', 'Not known'])
    await page().titles('changed-unknown').should.eql([UNKNOWN, UNKNOWN])
    await inspector().tabs().should.contain('[History]')
    await inspector().textOf('flag-history').should.equal('')
    await inspector().textOf('history-unknown').should.equal('Not known')
    await page().titles('history-unknown').should.eql([UNKNOWN])
  })
})
