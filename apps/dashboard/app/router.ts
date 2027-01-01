import EmberRouter from '@embroider/router'
import config from 'benchdog-dashboard/config/environment'

import routes from './route-map.ts'

export default class Router extends EmberRouter {
  location = config.locationType
  rootURL = config.rootURL
}

Router.map(routes)
