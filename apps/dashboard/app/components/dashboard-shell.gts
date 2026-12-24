import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { fn } from '@ember/helper'
import { on } from '@ember/modifier'
import { modifier } from 'ember-modifier'
import { AppShell, Badge, Collapsible, SidebarProvider } from '@ember-joinery/ember'

import type { NavGroup } from '../navigation.ts'
import CommandMenu from './command-menu.gts'

/** The browser keeps the rail (FR-20) under this key, and the open groups under `.groups`. */
const RAIL_KEY = 'benchdog.sidebar'
const GROUPS_KEY = 'benchdog.sidebar.groups'

/** The browser storage, or `null` when it fails (a private window, blocked site data). */
const storage = (): Storage | null => {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

const read = (key: string): string | null => {
  try {
    return storage()?.getItem(key) ?? null
  } catch {
    return null
  }
}

const write = (key: string, value: string) => {
  try {
    storage()?.setItem(key, value)
  } catch {
    // The state then stays for this visit only.
  }
}

/** The open state that the user gave each group, from the browser: `{ observe: false }`. */
function readGroups(): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(read(GROUPS_KEY) ?? '{}')
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(
      Object.entries(value).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'),
    )
  } catch {
    return {}
  }
}

/**
 * F6 and Shift+F6 move the focus between the panes (NFR-1 of the console workspace PRD): the
 * sidebar, the main content and the inspector of a list page, when it is open.
 */
const paneKeys = modifier((root: HTMLElement) => {
  const keydown = (event: KeyboardEvent) => {
    if (event.key !== 'F6') return
    const main = root.querySelector<HTMLElement>('main')
    // The panes do not overlap: the list of a list page is beside its inspector, both in main.
    const panes = [
      root.querySelector<HTMLElement>('[data-sidebar="sidebar"]'),
      root.querySelector<HTMLElement>('[data-jn-inspector-content]') ?? main,
      root.querySelector<HTMLElement>('[data-jn-inspector-pane]'),
    ].filter((pane): pane is HTMLElement => Boolean(pane?.checkVisibility()))
    if (panes.length < 2) return
    event.preventDefault()
    const at = panes.findIndex(pane => pane.contains(document.activeElement))
    const next = panes[(at + (event.shiftKey ? -1 : 1) + panes.length) % panes.length]!
    const target = next.matches('[data-jn-inspector-pane]')
      ? next
      : (next.querySelector<HTMLElement>('[aria-current="page"], [role="grid"], a[href], button') ?? main)
    target?.focus()
  }
  document.addEventListener('keydown', keydown)
  return () => document.removeEventListener('keydown', keydown)
})

/** An element that uses the E key for itself: a field or a menu. */
const TYPES_KEYS = 'input, textarea, select, [contenteditable], [role="menu"], [role="listbox"]'

/**
 * E moves the focus to the environment select, and opens its list where the browser lets a
 * script do that (FR-10 of the console workspace PRD). A field or a key with a modifier keeps E.
 */
const environmentKey = modifier((select: HTMLSelectElement) => {
  const keydown = (event: KeyboardEvent) => {
    if (event.key.toLowerCase() !== 'e' || event.defaultPrevented) return
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if ((event.target as HTMLElement | null)?.closest?.(TYPES_KEYS)) return
    event.preventDefault()
    select.focus()
    try {
      select.showPicker()
    } catch {
      // The browser lets only a user action open the list: the focus is enough.
    }
  }
  document.addEventListener('keydown', keydown)
  return () => document.removeEventListener('keydown', keydown)
})

/** `⌘K` on a Mac and `Ctrl K` elsewhere, as the command menu listens for both. */
const commandKey = () =>
  /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '') ? '⌘K' : 'Ctrl K'

/** `data-test-nav-<id>` on a link, as the tests of the pages before FR-20 find it. */
const testNav = modifier((element: Element, [id]: [string]) => {
  element.setAttribute(`data-test-nav-${id}`, '')
})

/**
 * The frame of the dashboard (FR-19): the Joinery `AppShell`, fullscreen. The default block goes
 * in `Main`, which is the one part that scrolls. A protected or production environment (`@live`)
 * gets the live banner: the shell header, a solid bar across the sidebar and the page, with
 * `@liveLine` after the name of the environment (FR-10 of the console workspace PRD).
 *
 * The sidebar (FR-20) is the Joinery `Sidebar`. At its top: the brand and the trigger, the
 * environment (E) and the "Go to or run…" field, which opens the command menu (⌘K). Then the
 * groups of `@groups`, with the saved views of the current page under its link, and the user at
 * its foot. The trigger, ⌘B (Ctrl+B) and the rail collapse it to its icons, each with a tooltip.
 * On a phone it is the off-canvas sheet. Each group label opens and closes its group. The browser
 * keeps the rail and the open groups. The group of the current page and each group of the rail
 * are always open.
 */
export default class DashboardShell extends Component<{
  Element: HTMLDivElement
  Args: {
    environment: string
    environments: readonly string[]
    userId: string | undefined
    role: string | undefined
    live: boolean
    /** The line of the live banner after the name of the environment. */
    liveLine?: string
    groups: readonly NavGroup[]
    /** The URL of a route, with the query parameters of a saved view, for the `href` of its link. */
    hrefFor: (route: string, query?: Record<string, string>) => string
    /** Opens the page of a route, with the query parameters of a saved view. */
    onNavigate: (route: string, query?: Record<string, string>) => void
    onEnvironmentChange: (name: string) => void
    /** The width under which the sidebar is a sheet. Default 768, as Joinery's. */
    mobileBreakpoint?: number
  }
  Blocks: { default: [] }
}> {
  @tracked open = read(RAIL_KEY) !== 'rail'
  @tracked groupState = readGroups()
  @tracked commandOpen = false

  setCommandOpen = (open: boolean) => {
    this.commandOpen = open
  }

  openCommand = () => this.setCommandOpen(true)

  commandKey = commandKey()

  setOpen = (open: boolean) => {
    this.open = open
    write(RAIL_KEY, open ? 'expanded' : 'rail')
  }

  isGroupOpen = (group: NavGroup, rail: boolean) =>
    rail || group.current || this.groupState[group.id] !== false

  setGroupOpen = (id: string, open: boolean) => {
    this.groupState = { ...this.groupState, [id]: open }
    write(GROUPS_KEY, JSON.stringify(this.groupState))
  }

  /**
   * A plain click opens the page in the app, and closes the sheet on a phone. A click with a
   * modifier key (a new tab) keeps the browser's own action.
   */
  follow = (
    route: string,
    query: Record<string, string> | undefined,
    closeSheet: (open: boolean) => void,
    event: MouseEvent,
  ) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return
    event.preventDefault()
    closeSheet(false)
    this.args.onNavigate(route, query)
  }

  change = (event: Event) =>
    this.args.onEnvironmentChange((event.target as HTMLSelectElement).value)

  <template>
    <SidebarProvider
      @name="dashboard-nav"
      @open={{this.open}}
      @onOpenChange={{this.setOpen}}
      @cookieName={{false}}
      @mobileBreakpoint={{@mobileBreakpoint}}
      class="bd-sidebar-provider"
      as |s|
    >
      <AppShell @fullscreen={{true}} @name="dashboard" class="bd-shell" data-live={{if @live "true"}} {{paneKeys}} ...attributes as |shell|>
        {{#if @live}}
          <shell.Header @material={{false}} @scrollEdge="none" class="bd-live-banner" data-test-live-banner>
            <span class="bd-live-env">{{@environment}}</span>
            {{#if @liveLine}}<span class="bd-live-line">{{@liveLine}}</span>{{/if}}
          </shell.Header>
        {{/if}}
        <shell.Sidebar @label="Main" class="bd-sidebar" data-state={{s.state}}>
          {{#if s.isMobile}}
            <div class="bd-mobile-bar">
              <a class="bd-brand" href="#/"><img src="./favicon.svg" alt="" width="28" height="28" />Benchdog</a>
              <s.Trigger @label="Menu" />
            </div>
          {{/if}}
          <s.Sidebar
            @collapsible="icon"
            @mobileTitle="Benchdog"
            @mobileDescription="The pages of the dashboard."
            class="bd-sidebar-panel"
          >
            <s.Header class="bd-sidebar-head">
              <div class="bd-sidebar-brand-row">
                <a class="bd-brand" href="#/"><img src="./favicon.svg" alt="" width="24" height="24" /><span class="bd-brand-name">Benchdog</span></a>
                {{#unless s.isMobile}}
                  <s.Trigger @label="Sidebar" class="bd-sidebar-trigger" />
                {{/unless}}
              </div>
              <label class="bd-env">
                <span class="bd-env-label">Environment</span>
                <span class="bd-env-select">
                  <select data-test-environment aria-keyshortcuts="E" {{environmentKey}} {{on "change" this.change}}>
                    {{#each @environments as |name|}}
                      <option value={{name}} selected={{if (eq name @environment) true}}>{{name}}</option>
                    {{/each}}
                  </select>
                  <kbd class="bd-kbd" aria-hidden="true">E</kbd>
                </span>
              </label>
              <button
                type="button"
                class="bd-command-field"
                aria-keyshortcuts="Meta+K Control+K"
                data-test-command-field
                {{on "click" this.openCommand}}
              >
                <svg class="bd-nav-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M8.5 3a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11M13 13l4 4" /></svg>
                <span class="bd-command-text">Go to or run…</span>
                {{! The key is in CSS content: it is not a part of the name of the button. }}
                <kbd class="bd-kbd" data-key={{this.commandKey}} aria-hidden="true"></kbd>
              </button>
            </s.Header>
            <s.Content class="bd-nav">
              {{#let (isRail s.state s.isMobile) as |rail|}}
                {{#each @groups as |group|}}
                  <Collapsible
                    @name={{concat "nav-" group.id}}
                    @open={{this.isGroupOpen group rail}}
                    @onOpenChange={{fn this.setGroupOpen group.id}}
                    @disabled={{or group.current rail}}
                    class="bd-nav-group"
                    as |c|
                  >
                    <s.Group>
                      <s.GroupLabel @as="button" class="bd-nav-label" {{c.trigger}}>
                        {{group.label}}
                        <svg class="bd-nav-chevron" viewBox="0 0 20 20" aria-hidden="true"><path d="m6 8 4 4 4-4" /></svg>
                      </s.GroupLabel>
                      <c.Content>
                        <s.GroupContent>
                          <s.Menu>
                            {{#each group.items as |item|}}
                              <s.MenuItem data-count={{if item.count "true"}}>
                                <s.MenuButton
                                  @as="a"
                                  @isActive={{item.active}}
                                  @tooltip={{item.label}}
                                  href={{@hrefFor item.route}}
                                  aria-current={{if item.active "page"}}
                                  {{testNav item.id}}
                                  {{on "click" (fn this.follow item.route undefined s.setOpenMobile)}}
                                >
                                  <svg class="bd-nav-icon" viewBox="0 0 20 20" aria-hidden="true"><path d={{item.icon}} /></svg>
                                  <span>{{item.label}}</span>
                                </s.MenuButton>
                                {{#if item.count}}
                                  <s.MenuBadge role="status" aria-label={{item.countLabel}} class="bd-nav-count">{{item.count}}</s.MenuBadge>
                                {{/if}}
                                {{#if item.views.length}}
                                  <s.MenuSub class="bd-nav-views">
                                    {{#each item.views as |view|}}
                                      <s.MenuSubItem>
                                        <s.MenuSubButton
                                          href={{@hrefFor item.route view.query}}
                                          data-test-nav-view
                                          {{on "click" (fn this.follow item.route view.query s.setOpenMobile)}}
                                        >
                                          <span data-test-nav-view-label>{{view.label}}</span>
                                          <span class="bd-nav-view-count">{{view.count}}</span>
                                        </s.MenuSubButton>
                                      </s.MenuSubItem>
                                    {{/each}}
                                  </s.MenuSub>
                                {{/if}}
                              </s.MenuItem>
                            {{/each}}
                          </s.Menu>
                        </s.GroupContent>
                      </c.Content>
                    </s.Group>
                  </Collapsible>
                {{/each}}
              {{/let}}
            </s.Content>
            <s.Footer class="bd-sidebar-foot">
              <span class="bd-user" data-test-user>
                <span class="bd-avatar" aria-hidden="true">{{initial @userId}}</span>
                <span class="bd-user-id">{{@userId}}</span>
                <Badge @variant="secondary">{{@role}}</Badge>
              </span>
            </s.Footer>
            <s.Rail @label="Collapse or expand the sidebar" />
          </s.Sidebar>
        </shell.Sidebar>
        <shell.Main class="bd-content">
          <div class="bd-main" data-test-workspace>{{yield}}</div>
        </shell.Main>
        <CommandMenu @groups={{@groups}} @open={{this.commandOpen}} @onOpenChange={{this.setCommandOpen}} />
      </AppShell>
    </SidebarProvider>
  </template>
}

const eq = (a: unknown, b: unknown) => a === b
const or = (a: unknown, b: unknown) => Boolean(a || b)
const concat = (...parts: string[]) => parts.join('')

/** The sidebar is a rail: collapsed to its icons, on a desktop. */
const isRail = (state: string, mobile: boolean) => !mobile && state === 'collapsed'

const initial = (id: string | undefined) => (id ?? '?').charAt(0).toUpperCase()
