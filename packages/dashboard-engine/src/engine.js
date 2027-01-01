import { Engine } from '@veneer-ts/engines'
import modules from 'benchdog:modules'
import './benchdog.css'

export default class BenchdogEngine extends Engine {
  engineName = 'benchdog'
  modules = modules
  dependencies = { services: ['benchdog-host'] }
}
