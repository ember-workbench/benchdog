import Component from '@glimmer/component'
import { service } from '@ember/service'
import type Owner from '@ember/owner'
import { registerDestructor } from '@ember/destroyable'
import type RouterService from '@ember/routing/router-service'

import DashboardShell from '../components/dashboard-shell.gts'
import type { Flag, FlagUsage } from '@benchdog-ts/core'

import { liveLine, navGroups, type NavView } from '../navigation.ts'
import { FLAG_CHIPS, inFlagChip } from '../summary.ts'
import type { Issue } from '../services/api.ts'
import type NavCountsService from '../services/nav-counts.ts'
import type SessionService from '../services/session.ts'

export default class Application extends Component {
  @service declare session: SessionService
  @service declare router: RouterService
  @service('nav-counts') declare navCounts: NavCountsService

  constructor(owner: Owner, args: object) {
    super(owner, args)
    // After each transition (a new page, a new environment, a decision): the badge counts again.
    const load = () => void this.navCounts.load()
    this.router.on('routeDidChange', load)
    registerDestructor(this, () => this.router.off('routeDidChange', load))
    load()
  }

  /** The groups of the sidebar (FR-20), with the current page and the badge counts. */
  get groups() {
    return navGroups({
      observe: this.session.observe,
      authz: this.session.authz,
      migrate: this.navCounts.migrate,
      current: this.router.currentRouteName ?? 'index',
      counts: this.navCounts.counts,
      views: this.views,
    })
  }

  /**
   * The saved views of the current page (FR-10 of the console workspace PRD), counted in the data
   * that the page loaded: no request. "My flags" and "Assigned to me" of the boards are not here:
   * a flag owner is free text, and an issue has no assignee (FW-4).
   */
  get views(): NavView[] {
    const route = this.router.currentRoute
    if (route?.name === 'index') {
      const model = modelOf<{ flags?: Flag[]; usage?: Record<string, FlagUsage> }>(route)
      if (!model?.flags) return []
      const count = (chip: 'rolling' | 'stale') =>
        model.flags!.filter(flag => inFlagChip(chip, flag, model.usage?.[flag.key])).length
      return (['rolling', 'stale'] as const).map(chip => ({
        label: FLAG_CHIPS.find(c => c.id === chip)!.label,
        query: { chip },
        count: count(chip),
      }))
    }
    if (route?.name === 'issues') {
      const model = modelOf<{ issues?: Issue[] }>(route)
      if (!model?.issues) return []
      const regressed = model.issues.filter(issue => issue.state === 'regressed').length
      return [{ label: 'Regressed', query: { state: 'regressed' }, count: regressed }]
    }
    return []
  }

  hrefFor = (route: string, query?: Record<string, string>) =>
    query ? this.router.urlFor(route, { queryParams: query }) : this.router.urlFor(route)

  navigate = (route: string, query?: Record<string, string>) =>
    void (query
      ? this.router.transitionTo(route, { queryParams: query })
      : this.router.transitionTo(route))

  switchEnvironment = (name: string) => {
    this.session.environment = name
    void this.router.refresh()
  }

  get environmentNames() {
    return this.session.environments.map(e => e.name)
  }

  /** Production, or an environment that needs approvals: the shell marks it, so no one edits it by accident. */
  get isLive() {
    return this.session.current?.protected === true || /^prod/.test(this.session.environment)
  }

  get liveLine() {
    return liveLine(this.session.current?.protected === true, this.router.currentRouteName ?? 'index')
  }

  <template>
    <DashboardShell
      @environment={{this.session.environment}}
      @environments={{this.environmentNames}}
      @userId={{this.session.me.user.id}}
      @role={{this.session.currentRole}}
      @live={{this.isLive}}
      @liveLine={{this.liveLine}}
      @groups={{this.groups}}
      @hrefFor={{this.hrefFor}}
      @onNavigate={{this.navigate}}
      @onEnvironmentChange={{this.switchEnvironment}}
    >
      {{outlet}}
    </DashboardShell>
  </template>
}

/** The model of a route, when the router has it. */
const modelOf = <T,>(route: object): T | undefined =>
  'attributes' in route ? (route.attributes as T | undefined) : undefined
