import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { click, fillIn, findAll, select, visit } from '@ember/test-helpers'

import { demoHost } from 'benchdog-dashboard/demo-host'
import type RouterService from '@ember/routing/router-service'
import type ApiService from 'benchdog-dashboard/services/api'

module('Acceptance | demo mode', function (hooks) {
  setupApplicationTest(hooks)

  hooks.beforeEach(async function () {
    const { api, fetch } = demoHost()
    ;(this.owner.lookup('service:api') as ApiService).use(fetch, api)
  })

  test('runs the real API in the browser, with seeded flags', async function (assert) {
    await visit('/')
    assert.ok(findAll('[data-test-flag]').length >= 4, 'it shows the seeded flags')
    assert.dom('[data-test-flag="new-checkout"] [data-test-state]').hasText('25% of actors')
  })

  test('shows code references for some flags, and none for others', async function (assert) {
    await visit('/flags/new-checkout')
    assert.ok(findAll('[data-test-ref]').length > 0, 'it shows the seeded references')
    await visit('/flags/legacy-export')
    assert.dom('[data-test-references-empty]').hasText('No references found')
  })

  test('a change goes into the audit log', async function (assert) {
    await visit('/flags/new-checkout')
    await fillIn('[data-test-fw-field="percentageOfActors"] input', '75')
    await fillIn('[data-test-fw-field="reason"] input', 'Try the demo')
    await click('[data-test-fw-submit]')
    assert.dom('[data-test-state]').hasText('75% of actors')
    await visit('/audit')
    assert.dom('[data-test-chain="valid"]').exists()
    assert.dom('[data-test-entry]').includesText('Try the demo')
  })

  test('shows segments, rules and an expression gate', async function (assert) {
    await visit('/segments')
    assert.ok(findAll('[data-test-segment-row]').length >= 2, 'it shows the seeded segments')
    assert
      .dom('[data-test-segment-row="design-partners"] [data-test-segment-summary]')
      .hasText('2 actors', 'it shows the seeded actor list')
    await visit('/flags/pricing-page')
    assert.ok(findAll('[data-test-rule]').length >= 2, 'it shows the seeded rules')
    await click('[data-test-rule="1"] [data-test-edit-rule]')
    assert
      .dom(
        '[data-test-rule="1"] [data-test-node="root.1"] [data-test-match] [data-test-option="Any"]',
      )
      .hasAria('pressed', 'true')
    await visit('/flags/search-v2')
    assert.dom('[data-test-expression-gate] [data-test-node="root"]').exists()
  })

  test('keeps the changes when the routes load again', async function (assert) {
    await visit('/flags/new-checkout')
    await fillIn('[data-test-fw-field="percentageOfActors"] input', '75')
    await fillIn('[data-test-fw-field="reason"] input', 'Keep it')
    await click('[data-test-fw-submit]')
    // The application route loads again, as after a change of the environment.
    await (this.owner.lookup('service:router') as RouterService).refresh()
    await visit('/')
    assert.dom('[data-test-flag="new-checkout"] [data-test-state]').hasText('75% of actors')
  })

  // WI-13 of the console workspace PRD: Ship only opens the flag page, and its label says so.
  test('the Significant experiment links to its flag page to ship the winner', async function (assert) {
    await visit('/')
    await select('[data-test-environment]', 'staging')
    await visit('/experiments?sel=new-checkout-revenue')
    assert.dom('[data-test-inspector-badge]').hasText('Significant')
    assert.dom('[data-test-ship]').hasText('Ship on the flag page')
    assert.dom('[data-test-ship]').hasAttribute('title', 'Open the flag new-checkout to serve on')
    await click('[data-test-ship]')
    assert.dom('h1').includesText('new-checkout')
  })
})
