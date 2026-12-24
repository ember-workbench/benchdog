import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { visit } from '@ember/test-helpers'

import { auditA11y, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { TrustHarness } from '../harnesses/trust.ts'

const trust = () => new TrustHarness()

/** An entry of the Observe audit log, as the admin API writes it. */
async function request(
  backend: Backend,
  kind: 'subjectExported' | 'subjectDeleted',
  subject: string,
  actor: string,
  reason?: string,
) {
  await backend.observeConfig.write(
    'development',
    { kind, subject },
    { actor: { id: actor }, source: 'dashboard', ...(reason === undefined ? {} : { reason }) },
  )
}

// The console API data PRD (2026-12-09), WI-7: FR-8, with NFR-1 and NFR-3.
module('Acceptance | console API data: data-request history', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('FR-8: Data requests lists each export and deletion, newest first', async function (assert) {
    await request(backend(), 'subjectDeleted', 'user:bo', 'alice', 'GDPR request 42')
    await request(backend(), 'subjectExported', 'user:eve', 'alice', 'Ticket 1')
    // An export of before this change, or with no reason: the reason cell shows —.
    await request(backend(), 'subjectExported', 'anon-7', 'bo')
    // Not a data request.
    await backend().observeConfig.write(
      'development',
      { kind: 'rules', rules: {} },
      { actor: { id: 'alice' }, source: 'dashboard', reason: 'Rules' },
    )
    await visit('/settings/subjects')
    await trust()
      .rows('data-request')
      .should.eql([
        'anon-7 Export bo — now',
        'user:eve Export alice Ticket 1 now',
        'user:bo Deletion alice GDPR request 42 now',
      ])
    await auditA11y(assert)
  })

  test('FR-8: an export with a reason is the first row after the export', async function (assert) {
    await request(backend(), 'subjectDeleted', 'user:bo', 'alice', 'GDPR request 42')
    await visit('/settings/subjects?sel=export')
    await trust().fill('Person to export', 'user:eve')
    await trust().fill('Reason', 'Ticket 1')
    await trust().click('Export')
    await trust()
      .textOf('export-summary')
      .should.equal('user:eve: 0 events, 0 consent choices, 0 aliases')
    await trust()
      .rows('data-request')
      .should.eql([
        'user:eve Export alice Ticket 1 now',
        'user:bo Deletion alice GDPR request 42 now',
      ])
    await auditA11y(assert)
  })

  test('FR-8: with no request, the page says so', async function () {
    await visit('/settings/subjects')
    await trust().rows('data-request').should.eql([])
    await trust().textOf('no-data-requests').should.equal('No data requests in development.')
  })
})
