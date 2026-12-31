import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { settled, visit, waitFor, waitUntil } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import type ApiService from 'benchdog-dashboard/services/api'
import { auditA11y, setupBackend } from '../helpers.ts'
import { ExplainPage, GrantsPage, RolesPage, UsersPage } from '../harnesses/access.ts'

module('Acceptance | access (Authz)', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('shows the Access link when the host has Authz', async function (assert) {
    await visit('/')
    assert.dom('[data-test-nav-access]').exists()
  })

  test('has no Access link when the host has no Authz', async function (assert) {
    backend().noAuthz = true
    await visit('/')
    assert.dom('[data-test-nav-access]').doesNotExist()
  })

  test('adds, lists and deletes a store role', async function (assert) {
    await visit('/access/roles')
    const page = new RolesPage(ember())
    assert.deepEqual(await page.names.texts(), ['accountant', 'viewer'])
    await page.add('auditor', 'invoice.read, audit.*', 'Quarter-end audit')
    assert.deepEqual(await page.names.texts(), ['accountant', 'auditor', 'viewer'])
    assert.true((await page.rowText('auditor')).includes('audit.*'))
    await auditA11y(assert)
    await page.remove('auditor', 'Audit is over')
    assert.deepEqual(await page.names.texts(), ['accountant', 'viewer'])
  })

  test('says why a role is not valid', async function (assert) {
    await visit('/access/roles')
    const page = new RolesPage(ember())
    await page.add('bad', 'invoice.re*', 'Try it')
    assert.true((await page.error.text()).includes('permission patterns'))
  })

  test('a viewer reads the roles, and cannot change them', async function (assert) {
    backend().user = { id: 'val' }
    await visit('/access/roles')
    const page = new RolesPage(ember())
    assert.deepEqual(await page.names.texts(), ['accountant', 'viewer'])
    assert.dom('[data-test-role-new]').doesNotExist()
    // The form shows only for a selected role, so select one.
    await page.select('viewer')
    assert.dom('[data-test-role="viewer"]').hasAttribute('data-selected', 'true')
    assert.dom('[data-test-role-save]').doesNotExist()
    assert.dom('[data-test-access-reason]').doesNotExist()
  })

  test('a viewer reads the grants, and cannot change them', async function (assert) {
    backend().user = { id: 'val' }
    await backend().authzStore.grant({ subject: 'auth0|1', role: 'accountant' })
    await visit('/access/grants')
    const page = new GrantsPage(ember())
    assert.deepEqual(await page.rows.texts(), ['auth0|1 accountant allow global'])
    assert.dom('[data-test-grant-revoke]').doesNotExist()
    assert.dom('[data-test-grant-save]').doesNotExist()
  })

  test('grants and revokes a role', async function (assert) {
    await visit('/access/grants')
    const page = new GrantsPage(ember())
    await page.add({ subject: 'auth0|1', role: 'accountant', tenant: 'org_acme' }, 'New accountant')
    await page.add({ subject: 'auth0|1', role: 'viewer', deny: true }, 'No reads')
    assert.deepEqual(await page.rows.texts(), [
      'auth0|1 accountant allow org_acme',
      'auth0|1 viewer deny global',
    ])
    await auditA11y(assert)
    await page.revoke(1, 'Undo')
    assert.strictEqual(await page.rows.count(), 1)
  })

  test('shows the effective roles and permissions of a user', async function (assert) {
    await backend().authzStore.grant({ subject: 'auth0|1', role: 'accountant', tenant: 'org_acme' })
    await visit('/access/users')
    const page = new UsersPage(ember())
    assert.deepEqual(await page.users.texts(), ['auth0|1'])
    await page.show('auth0|1', 'org_acme')
    assert.deepEqual(await page.effectiveRoles.texts(), ['accountant'])
    assert.deepEqual(await page.effectivePermissions.texts(), ['invoice.*'])
    await page.show('auth0|1', 'other')
    assert.strictEqual(await page.effectiveRoles.count(), 0)
    await auditA11y(assert)
  })

  test('the decision of one user does not show under another user', async function (assert) {
    for (const subject of ['auth0|1', 'auth0|2'])
      await backend().authzStore.grant({ subject, role: 'accountant' })
    await visit('/access/users?sel=auth0%7C1&tab=explain')
    const page = new UsersPage(ember())
    await page.explain('approve', 'invoice')
    assert.strictEqual(await page.explainResult.count(), 1)
    await visit('/access/users?sel=auth0%7C2&tab=explain')
    assert.strictEqual(await page.explainResult.count(), 0)
  })

  test('an error of Explain for one user does not show under another user', async function (assert) {
    for (const subject of ['auth0|1', 'auth0|2'])
      await backend().authzStore.grant({ subject, role: 'accountant' })
    const api = this.owner.lookup('service:api') as ApiService
    api.explain = () => Promise.reject(new Error('Down'))
    await visit('/access/users?sel=auth0%7C1&tab=explain')
    await new UsersPage(ember()).explain('approve', 'invoice')
    assert.dom('[data-test-access-error]').hasText('Down')
    await visit('/access/users?sel=auth0%7C2&tab=explain')
    assert.dom('[data-test-access-error]').doesNotExist()
  })

  test('a late answer of Explain does not remove the answer for the user of now', async function (assert) {
    for (const subject of ['auth0|1', 'auth0|2'])
      await backend().authzStore.grant({ subject, role: 'accountant' })
    const api = this.owner.lookup('service:api') as ApiService
    const explain = api.explain
    let answer = () => {}
    api.explain = body =>
      body.subject === 'auth0|1'
        ? new Promise(resolve => (answer = () => resolve(explain.call(api, body))))
        : explain.call(api, body)
    await visit('/access/users?sel=auth0%7C1&tab=explain')
    const page = new UsersPage(ember())
    await page.explain('approve', 'invoice')
    await visit('/access/users?sel=auth0%7C2&tab=explain')
    await page.explain('approve', 'invoice')
    assert.strictEqual(await page.explainResult.count(), 1)
    answer()
    await new Promise(resolve => setTimeout(resolve, 50))
    await settled()
    assert.strictEqual(await page.explainResult.count(), 1)
  })

  test('a late error of one user does not show under another user', async function (assert) {
    for (const subject of ['auth0|1', 'auth0|2'])
      await backend().authzStore.grant({ subject, role: 'accountant' })
    const api = this.owner.lookup('service:api') as unknown as {
      effective: (subject: string, tenant?: string) => Promise<unknown>
    }
    const effective = api.effective
    let fail = () => {}
    api.effective = (subject, tenant) =>
      subject === 'auth0|1'
        ? new Promise((_, reject) => (fail = () => reject(new Error('Too late'))))
        : effective.call(api, subject, tenant)
    void visit('/access/users?sel=auth0%7C1')
    await waitFor('[data-test-user-tenant]')
    const second = visit('/access/users?sel=auth0%7C2')
    await waitUntil(() => document.querySelector('[data-test-effective-role]'))
    fail()
    await second
    assert.dom('[data-test-access-error]').doesNotExist()
  })

  test('explains a decision, step by step', async function (assert) {
    await backend().authzStore.grant({ subject: 'auth0|1', role: 'accountant' })
    await visit('/access/explain')
    const page = new ExplainPage(ember())
    await page.explain({
      subject: 'auth0|1',
      action: 'approve',
      kind: 'invoice',
      id: 'i1',
      context: '{"freeze": true}',
    })
    assert.true((await page.result.text()).includes('DENY'))
    assert.true((await page.result.text()).includes('rule:freeze'))
    assert.true((await page.steps.texts()).some(t => t.includes('freeze') && t.includes('matched')))
    await auditA11y(assert)
  })
})
