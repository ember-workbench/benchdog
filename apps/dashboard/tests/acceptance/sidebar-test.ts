import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { currentURL, visit } from '@ember/test-helpers'

import { auditA11y, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { DashboardShellHarness } from '../harnesses/shell.ts'

const shell = () => new DashboardShellHarness()

/** A change that waits for a second person in `environment`. */
async function pendingApproval(backend: Backend, environment: string, n: number) {
  await backend.approvals.create({
    id: `approval-${environment}-${n}`,
    environment,
    state: 'pending',
    requestedBy: 'eve',
    requestedAt: new Date().toISOString(),
    reason: `Change ${n}`,
    decidedBy: null,
    change: { kind: 'putFlag', flag: { key: `flag-${n}` } },
  })
}

/** An error record in the development environment, in its own issue. */
function error(backend: Backend, type: string) {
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
            logRecords: [
              {
                timeUnixNano: `${BigInt(Date.now() - 3_600_000) * 1_000_000n}`,
                severityText: 'ERROR',
                severityNumber: 17,
                attributes: [
                  { key: 'exception.type', value: { stringValue: type } },
                  { key: 'exception.message', value: { stringValue: 'Failed' } },
                  { key: 'benchdog.fingerprint', value: { stringValue: type.padEnd(64, '0') } },
                ],
              },
            ],
          },
        ],
      },
    ],
  })
}

const ALL_GROUPS = [
  'Release: Flags, Segments, Audience, Approvals, Health',
  'Product: Events, Experiments',
  'Observe: Issues, Replays, Traces, Code, Logs, Alerts',
  'Trust: Privacy, Consent, Data requests, Audit log, Access',
]

// Phase 31c, WI-17: the sidebar has groups by job, an icon rail and count badges (FR-20).
module('Acceptance | sidebar', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('the brand opens all the flags, also from a filter and from a different page', async function (assert) {
    await backend().seed('development', { key: 'new-checkout' })
    await visit('/?q=check&chip=stale&sel=new-checkout&tab=history')
    await shell().openBrand()
    assert.strictEqual(currentURL(), '/')
    await visit('/?chip=stale')
    await visit('/segments')
    await shell().openBrand()
    assert.strictEqual(currentURL(), '/')
  })

  test('the sidebar has four groups by job, the environment at its top and the user at its foot', async function (assert) {
    await visit('/')
    await shell().groups().should.eql(ALL_GROUPS)
    await shell().top().should.eql(['environment', 'search'])
    await shell().foot().should.eql(['user'])
    await shell().view().should.equal('expanded')
    await auditA11y(assert)
  })

  test('with no Observe routes, only the groups with pages show', async function () {
    backend().noObserve = true
    await visit('/')
    await shell()
      .groups()
      .should.eql([
        'Release: Flags, Segments, Audience, Approvals, Health',
        'Trust: Audit log, Access',
      ])
  })

  test('the trigger collapses the sidebar to a rail of icons with tooltips', async function (assert) {
    await visit('/')
    await shell().tooltip('Replays').should.equal('')
    await shell().toggleSidebar()
    await shell().view().should.equal('rail')
    await shell().tooltip('Replays').should.equal('Replays')
    await shell().tooltip('Audit log').should.equal('Audit log')
    await auditA11y(assert)
    await shell().toggleSidebar()
    await shell().view().should.equal('expanded')
  })

  test('Ctrl+B and ⌘B collapse the sidebar to the rail and open it again', async function () {
    await visit('/')
    await shell().pressShortcut()
    await shell().view().should.equal('rail')
    await shell().pressShortcut()
    await shell().view().should.equal('expanded')
    await shell().pressShortcut(true)
    await shell().view().should.equal('rail')
  })

  test('the rail shows the icons of each group, also of a closed group', async function () {
    await visit('/')
    await shell().toggleGroup('Observe')
    await shell().toggleSidebar()
    await shell().navLinks().should.include('Replays')
    await shell().navigate('Replays')
    await shell()
      .page()
      .url()
      .should.match(/^\/replays/)
  })

  test('a group label opens and closes its group', async function () {
    await visit('/')
    await shell().isGroupOpen('Observe').should.be.true()
    await shell().toggleGroup('Observe')
    await shell().isGroupOpen('Observe').should.be.false()
    await shell()
      .groups()
      .should.eql(ALL_GROUPS.map(g => (g.startsWith('Observe') ? 'Observe' : g)))
    await shell().toggleGroup('Observe')
    await shell().groups().should.eql(ALL_GROUPS)
  })

  test('the group of the current page is always open', async function () {
    await visit('/')
    await shell().toggleGroup('Observe')
    await shell().toggleGroup('Release')
    await shell().isGroupOpen('Release').should.be.true()
    await visit('/replays')
    await shell().isGroupOpen('Observe').should.be.true()
    await shell().navigate('Flags')
    await shell().isGroupOpen('Observe').should.be.false()
  })

  test('Approvals and Issues show their counts for the current environment', async function (assert) {
    for (const n of [1, 2, 3]) await pendingApproval(backend(), 'development', n)
    await pendingApproval(backend(), 'production', 4)
    error(backend(), 'TypeError')
    error(backend(), 'RangeError')
    await visit('/')
    await shell().badges().should.eql(['Approvals 3 (3 pending)', 'Issues 2 (2 new)'])
    await auditA11y(assert)
    await shell().selectEnvironment('production')
    await shell().badges().should.eql(['Approvals 1 (1 pending)'])
  })

  test('a count of 0 shows no badge', async function () {
    await visit('/')
    await shell().badges().should.eql([])
  })

  test('a decision on an approval changes the count', async function () {
    backend().user = { id: 'amy' }
    backend().roles.amy!.development = 'viewer'
    await pendingApproval(backend(), 'regulated', 1)
    await visit('/')
    await shell().selectEnvironment('regulated')
    await shell().badges().should.eql(['Approvals 1 (1 pending)'])
    await shell().navigate('Approvals')
    await shell().page().fill('Reason for the decision', 'Fine by me')
    await shell().page().submit('Approve')
    await shell().badges().should.eql([])
  })

  test('the Tab key goes through the trigger, the environment, the search, the group labels and the links, expanded and as a rail', async function (assert) {
    await visit('/')
    // RELEASE has the current page, so its label is disabled: it is not in the path.
    await shell().tabOrder().should.eql([
      'Benchdog',
      'Sidebar',
      'Environment',
      'Search',
      'Flags',
      // The saved views of the current page (FR-10 of the console workspace PRD).
      'Rolling out 0',
      'Stale 0',
      'Segments',
      'Audience',
      'Approvals',
      'Health',
      'Product',
      'Events',
      'Experiments',
      'Observe',
      'Issues',
      'Replays',
      'Traces',
      'Code',
      'Logs',
      'Alerts',
      'Trust',
      'Privacy',
      'Consent',
      'Data requests',
      'Audit log',
      'Access',
    ])
    await auditA11y(assert)
    // The rail hides the group labels: the path has only the icons.
    await shell().toggleSidebar()
    const links = ALL_GROUPS.flatMap(g => g.split(': ')[1]!.split(', '))
    await shell()
      .tabOrder()
      .should.eql(['Benchdog', 'Sidebar', 'Environment', 'Search', ...links])
    await auditA11y(assert)
  })
})
