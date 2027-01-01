import Application from '@ember/application'
import compatModules from '@embroider/virtual/compat-modules'
import Resolver from 'ember-resolver'
import config from './config/environment'
// The styles of the components that the engine uses. The engine brings its own styles only.
import '@ember-joinery/ember/tokens.css'
import '@ember-joinery/ember/joinery.css'
import '@ember-formwright/ember/theme.css'
import '@ember-lattice/theme/lattice.css'
import './host.css'

export default class App extends Application {
  modulePrefix = config.modulePrefix
  Resolver = Resolver.withModules(compatModules)
  engines = { benchdog: { dependencies: { services: ['benchdog-host'] } } }
}
