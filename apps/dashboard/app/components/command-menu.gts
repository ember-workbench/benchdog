import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { fn } from '@ember/helper'
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'
import type Owner from '@ember/owner'
import { registerDestructor } from '@ember/destroyable'
import { modifier } from 'ember-modifier'
import Command, { CommandDialog } from '@ember-joinery/ember/components/command'

import type { NavGroup } from '../navigation.ts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

interface Args {
  groups: readonly NavGroup[]
  /** The shell holds the open state: its "Go to or run…" field opens the menu too. */
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** Runs `load` each time the menu opens: the field is in the DOM only while the menu is open. */
const onOpen = modifier((_element: Element, [load]: [() => Promise<void>]) => {
  void load()
})

interface Target {
  route: string
  model?: string
  sel?: string
}

/**
 * The command menu (the console workspace PRD, FR-4): ⌘K (Ctrl+K) opens it on each page. It lists
 * the pages of the sidebar, then the flags and the issues of the environment, which it loads each
 * time it opens. Enter or a click goes to the item. The shell holds the open state (`@open`).
 */
export default class CommandMenu extends Component<{ Args: Args }> {
  @service declare api: ApiService
  @service declare session: SessionService
  @service declare router: RouterService

  @tracked flags: string[] = []
  @tracked issues: { fingerprint: string; text: string }[] = []

  constructor(owner: Owner, args: Args) {
    super(owner, args)
    // ⌘K on a Mac and Ctrl+K elsewhere, on each system: the key of the menu in other tools.
    const keydown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.metaKey || event.ctrlKey)) return
      if (event.altKey || event.shiftKey) return
      event.preventDefault()
      this.args.onOpenChange(!this.args.open)
    }
    document.addEventListener('keydown', keydown)
    registerDestructor(this, () => document.removeEventListener('keydown', keydown))
  }

  get pages() {
    return this.args.groups.flatMap(group => group.items)
  }

  load = async () => {
    const env = this.session.environment
    if (!env) return
    const [flags, issues] = await Promise.all([
      this.api.flagSet(env).then(
        ({ set }) => Object.keys(set.flags).sort(),
        () => [],
      ),
      this.session.observe
        ? this.api.issues(env).then(
            list => list.map(i => ({ fingerprint: i.fingerprint, text: `${i.type} ${i.message}` })),
            () => [],
          )
        : [],
    ])
    if (this.isDestroying) return
    this.flags = flags
    this.issues = issues
  }

  go = (target: Target) => {
    this.args.onOpenChange(false)
    if (target.sel) void this.router.transitionTo(target.route, { queryParams: { sel: target.sel } })
    else if (target.model) void this.router.transitionTo(target.route, target.model)
    else void this.router.transitionTo(target.route)
  }

  <template>
    <CommandDialog
      @open={{@open}}
      @onOpenChange={{@onOpenChange}}
      @title="Go to or run"
      @description="Search the pages, the flags and the issues."
      @name="command-menu"
    >
      <Command @label="Command menu" as |c|>
        <c.Input placeholder="Go to a page, a flag or an issue…" {{onOpen this.load}} />
        <c.List>
          <c.Empty>Nothing found.</c.Empty>
          <c.Group @heading="Pages">
            {{#each this.pages as |page|}}
              <c.Item @value={{page.label}} @onSelect={{fn this.go (target page.route)}}>{{page.label}}</c.Item>
            {{/each}}
          </c.Group>
          {{#if this.flags.length}}
            <c.Group @heading="Flags">
              {{#each this.flags as |key|}}
                <c.Item @value={{key}} @onSelect={{fn this.go (target "flag" key)}}><span class="bd-mono">{{key}}</span></c.Item>
              {{/each}}
            </c.Group>
          {{/if}}
          {{#if this.issues.length}}
            <c.Group @heading="Issues">
              {{#each this.issues as |issue|}}
                <c.Item @value={{issue.text}} @onSelect={{fn this.go (target "issues" undefined issue.fingerprint)}}>{{issue.text}}</c.Item>
              {{/each}}
            </c.Group>
          {{/if}}
        </c.List>
      </Command>
    </CommandDialog>
  </template>
}

const target = (route: string, model?: string, sel?: string): Target => ({ route, model, sel })
