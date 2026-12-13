import { module, test } from 'qunit'

import { navGroups } from 'benchdog-dashboard/navigation'

const counts = { approvals: 0, issues: 0, migrations: 0 }
const trust = (authz: boolean, current = 'index') =>
  navGroups({ observe: true, authz, current, counts }).find(group => group.id === 'trust')!

module('Unit | navigation', function () {
  test('TRUST has the Access link only when the host has Authz', function (assert) {
    assert.deepEqual(
      trust(true).items.map(item => item.id),
      ['privacy', 'consent', 'subjects', 'audit', 'access'],
    )
    assert.false(trust(false).items.some(item => item.id === 'access'))
  })

  test('the Access link is current on each Access page', function (assert) {
    for (const route of ['access.roles', 'access.grants', 'access.users']) {
      const access = trust(true, route).items.find(item => item.id === 'access')!
      assert.true(access.active, route)
    }
    assert.false(trust(true, 'audit').items.find(item => item.id === 'access')!.active)
  })
})
