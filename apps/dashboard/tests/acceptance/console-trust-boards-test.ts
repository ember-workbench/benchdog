import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { currentURL, visit } from '@ember/test-helpers'

import { auditA11y, setupBackend } from '../helpers.ts'
import { ListInspectorHarness } from '../harnesses/inspector.ts'
import { TrustHarness } from '../harnesses/trust.ts'
import { WorkspaceHarness } from '../harnesses/workspace.ts'
import { DashboardShellHarness } from '../harnesses/shell.ts'

const inspector = () => new ListInspectorHarness()
const trust = () => new TrustHarness()
const workspace = () => new WorkspaceHarness()
const shell = () => new DashboardShellHarness()

const seedRules = (backend: ReturnType<ReturnType<typeof setupBackend>>) =>
  backend.observeConfig.write(
    'development',
    {
      kind: 'rules',
      rules: {
        redact: [
          { id: 'secrets', keys: ['password'], action: 'drop' },
          { id: 'people', detect: ['email'], action: 'hash' },
        ],
        unmask: ['.price', 'nav a'],
        capture: { console: ['warn', 'error'], networkAllow: [], headers: [], bodies: false },
      },
    },
    { actor: { id: 'seed' }, source: 'code', reason: 'seed' },
  )

// The console workspace PRD (2026-12-07), WI-14: the TRUST pages to their boards (A-T1…A-T5).
module('Acceptance | console workspace, trust pages to their boards', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('Access: the sections are in the toolbar, and /access opens Users', async function (assert) {
    await visit('/access')
    assert.strictEqual(currentURL(), '/access/users')
    await workspace().toolbarTitle().should.equal('Access')
    await workspace().toolbarActions().should.eql(['Users', 'Roles', 'Grants', 'Explain'])
  })

  test('Access: the nav link opens Users', async function (assert) {
    await visit('/')
    await shell().navigate('Access')
    assert.strictEqual(currentURL(), '/access/users')
  })

  test('Access, users: a table with roles and tenants, a query and a tenant field', async function (assert) {
    await backend().authzStore.grant({ subject: 'auth0|1', role: 'accountant', tenant: 'org_acme' })
    await backend().authzStore.grant({ subject: 'auth0|2', role: 'viewer' })
    await visit('/access/users')
    await trust()
      .rows('access-user')
      .should.eql(['auth0|1 accountant org_acme', 'auth0|2 viewer global'])
    await workspace().type('auth0|2')
    await trust().rows('access-user').should.eql(['auth0|2 viewer global'])
    assert.dom('[data-test-user-tenant]').hasAttribute('placeholder', 'All tenants')
    assert.dom('label[for="bd-user-tenant"]').hasText('Tenant')
    await workspace().keyHints().should.include('J K move')
    await auditA11y(assert)
  })

  test('Access, users: the inspector shows the grants, revokes one, and adds one', async function (assert) {
    await backend().authzStore.grant({ subject: 'auth0|1', role: 'accountant', tenant: 'org_acme' })
    await visit('/access/users')
    await trust().click('auth0|1')
    await inspector().title().should.equal('auth0|1')
    await inspector().tabs().should.eql(['[Effective permissions]', 'Explain'])
    await trust().rows('user-grant').should.eql(['accountant tenant org_acme Revoke'])

    await trust().select('Role', 'viewer')
    await trust().fill('Tenant of the grant', 'org_acme')
    await trust().fill('Reason', 'Reads invoices')
    await trust().click('Add the grant')
    await trust()
      .rows('user-grant')
      .should.eql(['accountant tenant org_acme Revoke', 'viewer tenant org_acme Revoke'])
    await auditA11y(assert)

    await trust().fill('Reason', 'Left the team')
    await trust().click('Revoke accountant in org_acme')
    await trust().rows('user-grant').should.eql(['viewer tenant org_acme Revoke'])
  })

  test('Access, users: the Explain tab says why an action is denied', async function (assert) {
    await backend().authzStore.grant({ subject: 'auth0|1', role: 'viewer', tenant: 'org_acme' })
    await visit('/access/users?sel=auth0%7C1')
    await inspector().selectTab('Explain')
    assert.strictEqual(currentURL(), '/access/users?sel=auth0%7C1&tab=explain')
    await trust().fill('Action', 'invoice.approve')
    await trust().fill('Resource kind', 'invoice')
    await trust().click('Explain')
    await trust().textOf('user-explain-result').should.include('Denied')
    assert.dom('[data-test-user-explain] a[href$="/access/explain"]').exists()
  })

  test('Audit log: the query bar and the kind chips filter the entries', async function (assert) {
    await backend().seed('development', { key: 'a' })
    await backend().seedSegment('development', 'beta', {
      attribute: 'country',
      op: 'in',
      values: ['CA'],
    })
    await visit('/audit')
    await workspace().toolbarActions().should.eql(['Export CSV'])
    assert.dom('[data-test-chain="valid"]').exists('the hash chain check stays')
    await workspace().chips().should.eql(['Flags · 1', 'Segments · 1'])
    await workspace().chip('Segments · 1')
    await trust().rows('entry').should.eql(['now, entry 2 seed segment.create beta seed'])
    assert.strictEqual(currentURL(), '/audit?kind=segment')
    await workspace().chip('Segments · 1')
    await workspace().type('flag.create')
    await trust().rows('entry').should.eql(['now, entry 1 seed flag.create a seed'])
    await workspace().times().should.eql(['now (title)'])
    await auditA11y(assert)
  })

  test('Audit log: the inspector shows a before and after diff', async function (assert) {
    await backend().seed('development', { key: 'a', enabled: false })
    await backend().seed('development', { key: 'a', enabled: true })
    await visit('/audit?sel=2')
    await inspector().title().should.equal('flag.update')
    await trust().rows('diff-line').should.eql(['- enabled: false', '+ enabled: true'])
    await auditA11y(assert)
  })

  test('Data requests: New deletion opens a form that needs the person id typed again', async function (assert) {
    await visit('/settings/subjects')
    await workspace().toolbarActions().should.eql(['New export', 'New deletion'])
    await trust().click('New deletion')
    assert.strictEqual(currentURL(), '/settings/subjects?sel=delete')
    await inspector().title().should.equal('Delete the data of one person')
    await trust().textOf('delete-warning').should.include('You cannot undo a deletion.')
    await trust().fill('Person to delete', 'user:7')
    await trust().fill('Reason', 'Request 12')
    await trust().fill('Type the person id to confirm', 'user:8')
    await trust().click('Delete the data')
    await trust().textOf('fw-error').should.equal('Type user:7 to confirm.')
    await trust().fill('Type the person id to confirm', 'user:7')
    await trust().click('Delete the data')
    await trust().textOf('deleted').should.equal('The data of user:7 is deleted.')
    await auditA11y(assert)
  })

  test('Data requests: New export shows the export in the inspector', async function (assert) {
    await visit('/settings/subjects')
    await trust().click('New export')
    assert.strictEqual(currentURL(), '/settings/subjects?sel=export')
    await inspector().title().should.equal('Export the data of one person')
    await trust().fill('Person to export', 'user:7')
    await trust().click('Export')
    await trust()
      .textOf('export-summary')
      .should.equal('user:7: 0 events, 0 consent choices, 0 aliases')
  })

  test('Consent: radios for the mode, what each choice turns on, and the previews', async function (assert) {
    await backend().observeConfig.write(
      'development',
      { kind: 'rules', rules: { consent: { mode: 'opt-in', version: '2026-11' } } },
      { actor: { id: 'seed' }, source: 'code', reason: 'seed' },
    )
    await visit('/settings/consent')
    await trust()
      .radios('mode')
      .should.eql([
        '[Opt in · nothing records until the person agrees (EU, UK)]',
        'Opt out · records until the person says no (US)',
      ])
    await trust()
      .rows('consent-choice')
      .should.eql(['Accept all Yes Yes Yes Yes', 'Refuse all No No Yes, without user id No'])
    await trust()
      .textOf('consent-payload')
      .should.equal('consent: { mode: "opt-in", version: "2026-11" }')
    await trust().choose(/^Opt out/)
    await trust()
      .textOf('consent-payload')
      .should.equal('consent: { mode: "opt-out", version: "2026-11" }')
    await trust().textOf('consent-preview').should.include('Accept all')
    await auditA11y(assert)
  })

  test('Privacy: a rule table with action badges, and summary cards with Edit', async function (assert) {
    await seedRules(backend())
    await visit('/settings/privacy')
    await trust().textOf('fw-label').should.equal('Redaction rules · 2')
    await trust().rows('redact-action').should.eql(['drop', 'hash'])
    await trust().textOf('unmask-summary').should.include('.price, nav a')
    await trust().textOf('capture-summary').should.include('Console levels warn, error')
    assert.dom('textarea[name="unmask"], [data-test-fw-field="unmask"] textarea').doesNotExist()
    await trust().click('Edit the replay unmask list')
    assert.dom('[data-test-fw-field="unmask"] textarea').exists()
    await workspace().keyHints().should.include('J K move')
    await auditA11y(assert)
  })
})
