import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { click, currentURL, visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import { auditA11y, setupBackend } from '../helpers.ts'
import { DashboardPageHarness } from '../harnesses/observe.ts'
import { ListInspectorHarness } from '../harnesses/inspector.ts'
import { RolesPage, UsersPage } from '../harnesses/access.ts'

const page = () => new DashboardPageHarness(ember())
const inspector = () => new ListInspectorHarness()

// The console workspace PRD (2026-12-07), WI-6: the TRUST pages as a list and an inspector.
module('Acceptance | console workspace, trust pages', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('Audit log: a click on an entry shows its details in the inspector', async function (assert) {
    await backend().seed('development', { key: 'a' })
    await backend().seed('development', { key: 'b' })
    await visit('/audit')
    await inspector().isOpen().should.be.false()

    await click('[data-test-entry="1"] a')
    await inspector().isOpen().should.be.true()
    await inspector().label().should.equal('Audit entry')
    await inspector().title().should.equal('flag.create')
    await inspector().textOf('audit-object').should.equal('a')
    assert.strictEqual(currentURL(), '/audit?sel=1')
    assert.true((await inspector().textOf('diff-line')).includes('key'), 'the after value shows')
    await auditA11y(assert)

    await visit('/audit?sel=2')
    await inspector().title().should.equal('flag.create')
    await inspector().clickInPane('Open the flag page')
    assert.strictEqual(currentURL(), '/flags/b')
  })

  test('Access, users: a click on a user shows the effective permissions in the inspector', async function (assert) {
    await backend().authzStore.grant({ subject: 'auth0|1', role: 'accountant', tenant: 'org_acme' })
    await visit('/access/users')
    const users = new UsersPage(ember())
    await users.show('auth0|1', 'org_acme')
    await inspector().label().should.equal('User')
    await inspector().title().should.equal('auth0|1')
    assert.strictEqual(currentURL(), '/access/users?sel=auth0%7C1')
    assert.true(
      (await inspector().textOf('effective')).includes('invoice.*'),
      'the permissions show',
    )
    await auditA11y(assert)

    await visit('/access/users?sel=auth0%7C1')
    await inspector().title().should.equal('auth0|1')
  })

  test('Access, roles: a click on a role shows its edit form in the inspector', async function (assert) {
    await visit('/access/roles')
    await click('[data-test-role="viewer"] a')
    await inspector().label().should.equal('Role')
    await inspector().title().should.equal('viewer')
    assert.strictEqual(currentURL(), '/access/roles?sel=viewer')
    assert.dom('[data-test-role-permissions-field]').hasValue('invoice.read')
    await auditA11y(assert)

    await visit('/access/roles?sel=accountant')
    await inspector().title().should.equal('accountant')

    await click('[data-test-role-new]')
    await inspector().title().should.equal('New role')
    assert.strictEqual(currentURL(), '/access/roles?sel=new')
    const roles = new RolesPage(ember())
    assert.deepEqual(await roles.names.texts(), ['accountant', 'viewer'])
  })

  test('Privacy: a click on a redaction rule shows its controls in the inspector', async function (assert) {
    await backend().observeConfig.write(
      'development',
      {
        kind: 'rules',
        rules: {
          redact: [
            { id: 'secrets', keys: ['password'], action: 'drop' },
            { id: 'people', detect: ['email'], action: 'hash' },
          ],
        },
      },
      { actor: { id: 'seed' }, source: 'code', reason: 'seed' },
    )
    await visit('/settings/privacy')
    await inspector().isOpen().should.be.false()
    await page()
      .rules()
      .rules()
      .should.eql(['secrets keys password drop', 'people detect email hash'])

    await click('[data-test-redact-rule="2"] a')
    await inspector().label().should.equal('Redaction rule')
    await inspector().title().should.equal('Rule 2: people')
    assert.strictEqual(currentURL(), '/settings/privacy?sel=2')
    assert.dom('[aria-label="Value of rule 2"]').hasValue('email')
    await auditA11y(assert)

    await visit('/settings/privacy?sel=1')
    await inspector().title().should.equal('Rule 1: secrets')
  })
})
