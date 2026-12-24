import { module, test } from 'qunit'
import type { MigrationDetail, MigrationSummary } from '@benchdog-ts/migrate'

import { demoMigrations, migrateApi } from 'benchdog-dashboard/demo-migrate'

import schema from '../../../../spec/schema/migrate/admin.schema.json'
import { schemaErrors } from '../schema.ts'

const BASE = 'http://benchdog.test/api/migrate'

function api(user = 'you') {
  const handle = migrateApi({
    migrations: demoMigrations(),
    basePath: '/api/migrate',
    user: () => user,
    role: () => 'admin',
  })
  return async (method: string, path: string, body?: unknown) => {
    const response = await handle(
      new Request(`${BASE}${path}`, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    )
    return { status: response!.status, data: (await response!.json()) as unknown }
  }
}

module('Unit | demo migrate', function () {
  test('the list and each migration of the demo fit the admin schema', async function (assert) {
    const call = api()
    const list = await call('GET', '/migrations')
    assert.deepEqual(schemaErrors(schema, 'list', list.data), [])
    const { migrations } = list.data as { migrations: MigrationSummary[] }
    assert.deepEqual(
      migrations.map(m => `${m.id} ${m.phase} ${m.status}`),
      [
        'users-email-citext backfilling active',
        'orders-total-cents reads_ramping active',
        'sessions-to-redis soaking active',
        'invoices-address-split backfilling failed',
      ],
    )
    for (const m of migrations) {
      const detail = await call('GET', `/migrations/${m.id}`)
      assert.deepEqual(schemaErrors(schema, 'detail', detail.data), [], m.id)
    }
  })

  test('the schema check finds a value that does not fit', function (assert) {
    assert.deepEqual(schemaErrors(schema, 'gate', { name: 'a', open: 'yes', more: 1 }), [
      '$.open: is string, not boolean',
      '$: has an extra "more"',
    ])
    assert.deepEqual(schemaErrors(schema, 'list', { migrations: [{ id: 1 }] }).slice(0, 2), [
      '$.migrations[0]: has no "phase"',
      '$.migrations[0]: has no "status"',
    ])
  })

  test('an action gives a detail or a refusal that fits the schema', async function (assert) {
    const call = api()
    const refused = await call('POST', '/migrations/users-email-citext/actions', {
      action: 'advance',
      reason: 'Try',
    })
    assert.strictEqual(refused.status, 409)
    assert.deepEqual(schemaErrors(schema, 'refusal', refused.data), [])
    assert.deepEqual((refused.data as { missing: string[] }).missing, ['jobs_succeeded'])

    const approved = await call('POST', '/migrations/orders-total-cents/actions', {
      action: 'approve',
      reason: 'The numbers are good',
    })
    assert.strictEqual(approved.status, 200)
    assert.deepEqual(schemaErrors(schema, 'detail', approved.data), [])
    const detail = approved.data as MigrationDetail
    assert.strictEqual(detail.phase, 'cut_over')
    assert.strictEqual(detail.pendingRequest, null)
    assert.strictEqual(detail.events.at(-1)!.approvedBy, 'you')
  })

  test('the person who asked cannot approve the request', async function (assert) {
    const refused = await api('ana@example.com')('POST', '/migrations/orders-total-cents/actions', {
      action: 'approve',
      reason: 'Me again',
    })
    assert.strictEqual((refused.data as { refusal: string }).refusal, 'self_approval')
  })
})
