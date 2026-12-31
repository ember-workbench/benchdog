import Application from 'benchdog-dashboard/app'
import config from 'benchdog-dashboard/config/environment'
import * as QUnit from 'qunit'
import { setApplication } from '@ember/test-helpers'
import { setup } from 'qunit-dom'
import { start as qunitStart, setupEmberOnerrorValidation } from 'ember-qunit'
import { install } from '@harnessed-ts/qunit'
import '@harnessed-ts/should/register'

// Each `.should` check that passes counts as an assertion of its test. Thus QUnit fails a test
// that checks nothing.
install(QUnit)

export function start() {
  setApplication(Application.create(config.APP))
  setup(QUnit.assert)
  setupEmberOnerrorValidation()
  qunitStart()
}
