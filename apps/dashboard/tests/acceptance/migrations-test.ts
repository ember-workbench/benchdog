import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { click, currentURL, fillIn, findAll, visit } from '@ember/test-helpers'
import type { TestContext } from '@ember/test-helpers'

import { demoMigrations } from 'benchdog-dashboard/demo-migrate'
import type { DemoMigration } from 'benchdog-dashboard/demo-migrate'
import { demoHost } from 'benchdog-dashboard/demo-host'
import type ApiService from 'benchdog-dashboard/services/api'
import type SessionService from 'benchdog-dashboard/services/session'

import { DashboardShellHarness } from '../harnesses/shell.ts'
import { auditA11y, setupBackend } from '../helpers.ts'

const USERS = '/migrations/users-email-citext'
const ORDERS = '/migrations/orders-total-cents'
const REASON = '[data-test-action-reason]'

/** The migrations of the demo, with a change to one of them. */
function migrations(id = '', change: (m: DemoMigration) => void = () => {}): DemoMigration[] {
  const list = demoMigrations()
  for (const m of list) if (m.id === id) change(m)
  return list
}

/** Removes the request of the demo: no request waits for approval. */
const noRequest = (m: DemoMigration) => void m.events.pop()

const texts = (selector: string) =>
  findAll(selector).map(e => e.textContent.trim().replace(/\s+/g, ' '))

module('Acceptance | migrations', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('the list shows each migration with its phase, status and next phase', async function (assert) {
    backend().migrations = migrations()
    await visit('/migrations')
    assert.strictEqual(findAll('[data-test-migration]').length, 4)

    const users = '[data-test-migration="users-email-citext"]'
    assert.dom(`${users} [data-test-phase]`).hasText('Backfilling')
    assert.dom(`${users} [data-test-status]`).hasText('Active')
    assert.dom(`${users} [data-test-reads]`).hasText('0%')
    assert
      .dom(`${users} [data-test-backfill]`)
      .hasText('1,840,000 of 4,200,000 rows (43%) Slow: replication_lag')
    assert.dom(`${users} [data-test-next]`).hasText('Backfilled 0 of 1 gates open')
    assert.dom(`${users} [data-test-waits]`).doesNotExist()

    const orders = '[data-test-migration="orders-total-cents"]'
    assert.dom(`${orders} [data-test-next]`).includesText('Cut over 1 of 1 gates open')
    assert.dom(`${orders} [data-test-waits]`).hasText('Waits for approval')
    assert
      .dom('[data-test-migration="invoices-address-split"] [data-test-status]')
      .hasText('Failed')
      .hasAttribute('data-status', 'failed')

    // The sidebar: the link, with the migrations that need a person.
    await new DashboardShellHarness().badges().should.eql(['Migrations 2 (2 to check)'])
    await auditA11y(assert)

    await click(`${users} [data-test-migration-link]`)
    assert.strictEqual(currentURL(), USERS)
    assert.dom('[data-test-nav-migrations]').hasAria('current', 'page')
  })

  test('the list says when the host has no Migrate runtime', async function (assert) {
    await visit('/migrations')
    assert
      .dom('[data-test-not-installed]')
      .hasText('Benchdog Migrate is not installed in this app.')
    assert.dom('[data-test-nav-migrations]').doesNotExist('the sidebar has no link')
  })

  test('the list says when the app has no migrations', async function (assert) {
    backend().migrations = []
    await visit('/migrations')
    assert.dom('[data-test-empty]').hasText('This app has no migrations.')
    assert.dom('[data-test-nav-migrations]').exists()
  })

  test('the page of a migration shows the plan, the phase track and the gates', async function (assert) {
    backend().migrations = migrations()
    await visit(USERS)
    assert.dom('[data-test-page-toolbar] h1').hasText('users-email-citext')
    assert.dom('[data-test-page-toolbar] [data-test-phase]').hasText('Backfilling')
    assert.dom('[data-test-owner]').hasText('owner: Identity Team')
    assert.dom('[data-test-columns]').hasText('users.email → users.email_ci')
    assert.dom('[data-test-flag]').hasText('migrate.users-email-citext')
    assert.dom('[data-test-deadline]').hasText('2027-01-15')
    assert.dom('[data-test-plan-hash]').hasText('3f9a1c7be2d0')
    assert
      .dom('[data-test-behaviour]')
      .includesText('The app writes to both sides. It reads from the old side.')

    assert.deepEqual(texts('[data-test-phase-step]'), [
      'Planned',
      'Expanded',
      'Dual writing',
      'Backfilling',
      'Backfilled',
      'Verifying',
      'Reads ramping',
      'Cut over',
      'Soaking',
      'Cleanup merged',
      'Contracted',
      'Closed',
    ])
    assert.dom('[data-test-phase-step][aria-current]').exists({ count: 1 }).hasText('Backfilling')
    assert.dom('[data-test-phase-step="dual_writing"]').hasAttribute('data-state', 'done')
    assert.dom('[data-test-phase-step="verifying"]').hasAttribute('data-state', 'todo')

    assert.dom('[data-test-next-name]').hasText('Backfilled')
    assert.deepEqual(texts('[data-test-gate]'), ['The backfill jobs are complete Closed'])
    assert.dom('[data-test-gate="jobs_succeeded"]').hasAttribute('data-open', 'false')
    assert.dom('[data-test-needs-approval]').doesNotExist()

    assert.dom('[data-test-job="1"] [data-test-job-status]').hasText('running')
    assert
      .dom('[data-test-job="1"] [data-test-job-rows]')
      .hasText('1,840,000 of 4,200,000 rows (43%)')
    assert.dom('[data-test-job="1"] [role="progressbar"]').hasAria('valuenow', '43')
    assert.dom('[data-test-job="1"] [data-test-job-throttle]').hasText('replication_lag')
    assert.dom('[data-test-fact="writers"]').hasText('registered 3, ready 3')
    assert.dom('[data-test-fact="expandApplied"]').hasText('Yes')
    assert.strictEqual(findAll('[data-test-event]').length, 4)
    assert
      .dom('[data-test-event]')
      .includesText('Dual writing → Backfilling', 'the newest is first')
    assert.dom('[data-test-audit-invalid]').doesNotExist()
    await auditA11y(assert)
  })

  test('the page shows the checks and the error of a failed job', async function (assert) {
    backend().migrations = migrations()
    await visit('/migrations/invoices-address-split')
    assert.dom('[data-test-page-toolbar] [data-test-status]').hasText('Failed')
    assert
      .dom('[data-test-job-error]')
      .hasText('PG::LockNotAvailable: canceling statement due to lock timeout')
    assert.dom('[data-test-retry]').exists()
    assert.dom('[data-test-pause]').doesNotExist()
    assert.dom('[data-test-no-checks]').exists()

    await visit(ORDERS)
    assert.strictEqual(findAll('[data-test-check]').length, 2)
    assert
      .dom('[data-test-check]')
      .hasText(
        'Invariant forward total_cents = round(total * 100) 912,400 0 – 2026-11-25 10:00 UTC',
      )
  })

  test('Advance moves the migration to the next phase', async function (assert) {
    backend().migrations = migrations('users-email-citext', m => {
      m.facts = { ...m.facts, jobs: { total: 1, succeeded: 1 } }
    })
    await visit(USERS)
    assert.dom('[data-test-gate="jobs_succeeded"]').hasAttribute('data-open', 'true')

    await click('[data-test-advance]')
    assert.dom('[data-test-error]').hasText('Say why, in the reason field.')
    assert.dom('[data-test-page-toolbar] [data-test-phase]').hasText('Backfilling')

    await fillIn(REASON, 'The jobs are done')
    await click('[data-test-advance]')
    assert.dom('[data-test-error]').doesNotExist()
    assert.dom('[data-test-page-toolbar] [data-test-phase]').hasText('Backfilled')
    assert.dom('[data-test-phase-step][aria-current]').hasText('Backfilled')
    assert.dom('[data-test-next-name]').hasText('Verifying')
    assert.dom(REASON).hasValue('')
    assert
      .dom('[data-test-event]')
      .includesText('advance Backfilling → Backfilled alice – The jobs are done')
  })

  test('a refusal for closed gates names the gates', async function (assert) {
    backend().migrations = migrations()
    await visit('/migrations/sessions-to-redis')
    assert
      .dom('[data-test-gate="reference_scan_clean"] [data-test-gate-state]')
      .hasText('You confirm it in the action')
    await visit(USERS)
    await fillIn(REASON, 'Go')
    await click('[data-test-advance]')
    assert
      .dom('[data-test-error]')
      .hasText('These gates are closed: The backfill jobs are complete.')
    assert.dom('[data-test-page-toolbar] [data-test-phase]').hasText('Backfilling')
    assert.dom(REASON).hasValue('Go', 'the reason stays for the next try')
  })

  test('a second person approves a request for the cut over', async function (this: TestContext, assert) {
    backend().migrations = migrations('orders-total-cents', noRequest)
    backend().user = { id: 'eve' }
    await visit(ORDERS)
    assert.dom('[data-test-needs-approval]').exists()
    assert.dom('[data-test-advance]').doesNotExist('the cut over has no Advance button')
    assert.dom('[data-test-request]').doesNotExist()

    await fillIn(REASON, 'The shadow reads match')
    await click('[data-test-request-approval]')
    assert.dom('[data-test-request]').includesText('eve asked for Cut over')
    assert.dom('[data-test-request]').includesText('“The shadow reads match”')
    assert.dom('[data-test-own-request]').hasText('Another person must approve your request.')
    assert.dom('[data-test-approve]').doesNotExist('the person who asked sees no Approve button')
    assert.dom('[data-test-withdraw]').exists()
    assert.dom('[data-test-request-approval]').doesNotExist()
    assert.dom('[data-test-page-toolbar] [data-test-phase]').hasText('Reads ramping')

    // The second person signs in.
    backend().user = { id: 'alice' }
    await (this.owner.lookup('service:session') as SessionService).load()
    await visit('/migrations')
    await visit(ORDERS)
    assert.dom('[data-test-own-request]').doesNotExist()
    await fillIn(REASON, 'I checked the numbers')
    await click('[data-test-approve]')
    assert.dom('[data-test-page-toolbar] [data-test-phase]').hasText('Cut over')
    assert.dom('[data-test-request]').doesNotExist()
    assert
      .dom('[data-test-event]')
      .includesText('advance Reads ramping → Cut over eve alice I checked the numbers')
    assert.dom('[data-test-verify-reverse]').exists('the reverse verify starts at the cut over')
  })

  test('an editor with no approver role cannot approve, and can withdraw', async function (assert) {
    backend().migrations = migrations()
    backend().user = { id: 'eve' }
    await visit(ORDERS)
    assert.dom('[data-test-request]').includesText('ana@example.com asked for Cut over')
    assert.dom('[data-test-approve]').doesNotExist()
    await fillIn(REASON, 'Not yet')
    await click('[data-test-withdraw]')
    assert.dom('[data-test-request]').doesNotExist()
    assert.dom('[data-test-request-approval]').exists()
  })

  test('the ramp buttons set the percent of the reads', async function (assert) {
    backend().migrations = migrations('orders-total-cents', noRequest)
    await visit(ORDERS)
    assert.dom('[data-test-read-percent]').hasText('100% of the reads use the new side.')
    assert.deepEqual(texts('[data-test-ramp-step]'), ['1%', '10%', '50%', '100%'])
    assert.dom('[data-test-ramp-step="100"]').hasAria('pressed', 'true')

    await fillIn(REASON, 'Go back to half')
    await click('[data-test-ramp-step="50"]')
    assert.dom('[data-test-read-percent]').hasText('50% of the reads use the new side.')
    assert.dom('[data-test-ramp-step="50"]').hasAria('pressed', 'true')
    assert.dom('[data-test-gate="reads_at_100"]').hasAttribute('data-open', 'false')

    await visit(USERS)
    assert.dom('[data-test-ramp]').doesNotExist('the ramp shows only in Reads ramping')
  })

  test('a rollback asks for a confirmation', async function (assert) {
    backend().migrations = migrations()
    await visit(USERS)
    await fillIn(REASON, 'The plan is wrong')
    await click('[data-test-rollback]')
    assert.dom('[data-test-rollback-confirm]').includesText('A rollback ends this migration.')
    assert.dom('[data-test-page-toolbar] [data-test-phase]').hasText('Backfilling')
    await click('[data-test-rollback-no]')
    assert.dom('[data-test-rollback-confirm]').doesNotExist()

    await click('[data-test-rollback]')
    await click('[data-test-rollback-yes]')
    assert.dom('[data-test-page-toolbar] [data-test-phase]').hasText('Rolled back')
    assert.dom('[data-test-phase-step][aria-current]').hasText('Rolled back')
    assert.dom('[data-test-at-end]').exists()
    assert.dom('[data-test-next-phase] button').doesNotExist()
  })

  test('the question for a rollback does not go to another migration', async function (assert) {
    backend().migrations = migrations()
    await visit(USERS)
    await fillIn(REASON, 'The new column is wrong')
    await click('[data-test-rollback]')
    assert.dom('[data-test-rollback-confirm]').exists()
    await visit(ORDERS)
    assert.dom('[data-test-rollback-confirm]').doesNotExist()
    assert.dom(REASON).hasValue('')
  })

  test('Pause and Resume change the status', async function (assert) {
    backend().migrations = migrations()
    await visit(USERS)
    await fillIn(REASON, 'The database is busy')
    await click('[data-test-pause]')
    assert.dom('[data-test-page-toolbar] [data-test-status]').hasText('Paused')
    await fillIn(REASON, 'Go')
    await click('[data-test-advance]')
    assert
      .dom('[data-test-error]')
      .hasText('The migration is not active. Resume it or retry it first.')
    await click('[data-test-resume]')
    assert.dom('[data-test-page-toolbar] [data-test-status]').hasText('Active')
  })

  test('the last phase asks for two statements', async function (assert) {
    backend().migrations = migrations('users-email-citext', m => {
      m.phase = 'contracted'
    })
    await visit(USERS)
    assert.dom('[data-test-attest-references]').doesNotExist()
    await fillIn(REASON, 'Close it')
    await click('[data-test-flag-archived]')
    await click('[data-test-advance]')
    assert.dom('[data-test-error]').hasText('These gates are closed: The scaffolding is removed.')
    await click('[data-test-scaffolding-removed]')
    await click('[data-test-advance]')
    assert.dom('[data-test-page-toolbar] [data-test-phase]').hasText('Closed')
  })

  test('the cleanup asks for the count of the references', async function (assert) {
    backend().migrations = migrations('sessions-to-redis', m => {
      m.facts = { ...m.facts, soakHoursElapsed: 80, cleanupDeployed: true }
      m.events.push({
        ...m.events.at(-1)!,
        action: 'request',
        fromPhase: 'soaking',
        toPhase: 'cleanup_merged',
        actorKind: 'person',
        actorId: 'eve',
        reason: 'The soak is over',
      })
    })
    await visit('/migrations/sessions-to-redis')
    assert.dom('[data-test-attest-closed]').doesNotExist()
    await fillIn(REASON, 'I searched the code')
    await fillIn('[data-test-reference-count]', '2')
    await click('[data-test-approve]')
    assert
      .dom('[data-test-error]')
      .hasText('These gates are closed: No code refers to the old columns.')
    await fillIn('[data-test-reference-count]', '0')
    await click('[data-test-approve]')
    assert.dom('[data-test-page-toolbar] [data-test-phase]').hasText('Cleanup merged')
  })

  test('a viewer sees no action', async function (assert) {
    backend().migrations = migrations()
    backend().user = { id: 'val' }
    await visit(ORDERS)
    assert.dom('[data-test-gate]').exists('the gates show')
    assert.dom('[data-test-request]').exists('the request shows')
    assert
      .dom('[data-test-read-only]')
      .hasText('You need the editor role to change this migration.')
    assert.dom('[data-test-next-phase] button').doesNotExist()
    assert.dom(REASON).doesNotExist()
  })

  test('a broken audit trail shows a warning', async function (assert) {
    backend().migrations = migrations('users-email-citext', m => {
      m.auditValid = false
    })
    await visit(USERS)
    assert.dom('[data-test-audit-invalid]').includesText('The audit trail is not valid')
  })

  test('the live demo has migrations', async function (this: TestContext, assert) {
    const { api, fetch } = demoHost()
    ;(this.owner.lookup('service:api') as ApiService).use(fetch, api)
    await visit('/migrations')
    assert.strictEqual(findAll('[data-test-migration]').length, 4)
    await visit(ORDERS)
    assert.dom('[data-test-approve]').exists('the demo user can approve the request of Ana')
  })
})
