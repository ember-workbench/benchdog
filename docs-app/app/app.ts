import Application from '@ember/application'
import compatModules from '@embroider/virtual/compat-modules'
import Resolver from 'ember-resolver'
import loadInitializers from 'ember-load-initializers'
import config from 'docs-app/config/environment'
// Joinery: the tokens, a theme and the component styles, before the guide's own styles.
// The Scribe palette is a Joinery component, so it needs them too.
import '@ember-joinery/ember/tokens.css'
import '@ember-joinery/ember/themes/zinc.css'
import '@ember-joinery/ember/joinery.css'
import './styles/app.css'
// The shared Ember Workbench footer (scripts/workbench-footer/footer.mjs writes this copy).
import './styles/workbench-footer.css'
import './styles/workbench-guide.css'

export default class App extends Application {
  modulePrefix = config.modulePrefix
  podModulePrefix = config.podModulePrefix
  Resolver = Resolver.withModules(compatModules)
}

loadInitializers(App, config.modulePrefix, compatModules)
