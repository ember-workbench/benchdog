import EmberRouter from '@embroider/router'
import config from 'benchdog-dashboard/config/environment'

export default class Router extends EmberRouter {
  location = config.locationType
  rootURL = config.rootURL
}

Router.map(function () {
  this.route('flag', { path: '/flags/:key' })
  this.route('new-flag', { path: '/new' })
  this.route('segments')
  this.route('audience')
  this.route('audit')
  this.route('approvals')
  this.route('health')
  this.route('migrations')
  this.route('migration', { path: '/migrations/:id' })
  this.route('events')
  this.route('experiments')
  this.route('new-experiment', { path: '/experiments/new' })
  this.route('experiment', { path: '/experiments/:key' })
  this.route('issues')
  this.route('issue', { path: '/issues/:fingerprint' })
  this.route('releases')
  this.route('traces')
  this.route('trace', { path: '/traces/:trace_id' })
  this.route('code')
  this.route('logs')
  this.route('replays')
  this.route('alerts')
  this.route('new-alert-rule', { path: '/alerts/rules/new' })
  this.route('new-alert-channel', { path: '/alerts/channels/new' })
  this.route('replay', { path: '/replays/:replay_id' })
  this.route('events-schema', { path: '/events/schema' })
  this.route('privacy', { path: '/settings/privacy' })
  this.route('consent', { path: '/settings/consent' })
  this.route('subjects', { path: '/settings/subjects' })
  this.route('access', function () {
    this.route('users')
    this.route('roles')
    this.route('grants')
    this.route('explain')
  })
})
