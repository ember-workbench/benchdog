import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { fn } from '@ember/helper'
import { on } from '@ember/modifier'
import { modifier } from 'ember-modifier'
import { AppShell, Badge, Collapsible, SidebarProvider } from '@ember-joinery/ember'
import type { IconNode, SidebarBlockParams } from '@ember-joinery/ember'

import logo from '../images/favicon.svg'
import type { NavGroup, NavItem } from '../navigation.ts'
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

/** The panes that show. They do not overlap: the list of a list page is beside its inspector, both in main. */
const panesOf = (root: HTMLElement, main: HTMLElement | null) =>
  [
    root.querySelector<HTMLElement>('[data-sidebar="sidebar"]'),
    root.querySelector<HTMLElement>('[data-jn-inspector-content]') ?? main,
    root.querySelector<HTMLElement>('[data-jn-inspector-pane]'),
  ].filter((pane): pane is HTMLElement => Boolean(pane?.checkVisibility()))

/** The element of a pane that gets the focus. */
const focusTarget = (pane: HTMLElement, main: HTMLElement | null) =>
  pane.matches('[data-jn-inspector-pane]')
    ? pane
    : (pane.querySelector<HTMLElement>('[aria-current="page"], [role="grid"], a[href], button') ?? main)

/**
 * F6 and Shift+F6 move the focus between the panes (NFR-1 of the console workspace PRD): the
 * sidebar, the main content and the inspector of a list page, when it is open.
 */
const paneKeys = modifier((root: HTMLElement) => {
  const keydown = (event: KeyboardEvent) => {
    if (event.key !== 'F6') return
    const main = root.querySelector<HTMLElement>('main')
    const panes = panesOf(root, main)
    if (panes.length < 2) return
    event.preventDefault()
    const at = panes.findIndex(pane => pane.contains(document.activeElement))
    const next = panes[(at + (event.shiftKey ? -1 : 1) + panes.length) % panes.length]!
    focusTarget(next, main)?.focus()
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

const LiveBanner: TOC<{ Args: { environment: string; line: string | undefined } }> = <template>
  <span class="bd-live-env">{{@environment}}</span>
  {{#if @line}}<span class="bd-live-line">{{@line}}</span>{{/if}}
</template>

interface BrandArgs {
  sidebar: SidebarBlockParams
  hrefFor: DashboardShell['args']['hrefFor']
  follow: DashboardShell['follow']
}

/** The query parameters of the Flags page, with no filter and no selected flag. */
const ALL_FLAGS = { q: '', chip: '', sel: '', tab: 'overview' }

/** The brand opens all the flags. The router keeps the last filters of a page, so this clears them. */
const BrandLink: TOC<{ Args: BrandArgs & { size: string } }> = <template>
  <a
    class="bd-brand"
    href={{@hrefFor "index"}}
    {{on "click" (fn @follow "index" ALL_FLAGS @sidebar.setOpenMobile)}}
  ><img src={{logo}} alt="" width={{@size}} height={{@size}} /><span class="bd-brand-name">Benchdog</span></a>
</template>

/** Three lines: the menu of a phone. */
const MENU_ICON: IconNode = [
  ['path', { d: 'M4 7h16M4 12h16M4 17h16' }],
]

/**
 * On a phone: the menu button, with the brand. On a page with a toolbar the brand does not show,
 * and the button is at the start of the toolbar (`app.css`), so the phone has one bar.
 */
const MobileBar: TOC<{ Args: BrandArgs }> = <template>
  <div class="bd-mobile-bar">
    <BrandLink @sidebar={{@sidebar}} @hrefFor={{@hrefFor}} @follow={{@follow}} @size="28" />
    <@sidebar.Trigger @label="Menu" @icon={{MENU_ICON}} class="bd-menu-button" />
  </div>
</template>

const EnvironmentSelect: TOC<{ Args: { environment: string; environments: readonly string[]; onChange: (event: Event) => void } }> = <template>
  <label class="bd-env">
    <span class="bd-env-label">Environment</span>
    <span class="bd-env-select">
      <select data-test-environment aria-keyshortcuts="E" {{environmentKey}} {{on "change" @onChange}}>
        {{#each @environments as |name|}}
          <option value={{name}} selected={{if (eq name @environment) true}}>{{name}}</option>
        {{/each}}
      </select>
      <kbd class="bd-kbd" aria-hidden="true">E</kbd>
    </span>
  </label>
</template>

const CommandField: TOC<{ Args: { commandKey: string; onOpen: () => void } }> = <template>
  <button
    type="button"
    class="bd-command-field"
    aria-keyshortcuts="Meta+K Control+K"
    data-test-command-field
    {{on "click" @onOpen}}
  >
    <svg class="bd-nav-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M8.5 3a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11M13 13l4 4" /></svg>
    <span class="bd-command-text">Search</span>
    {{! The key is in CSS content: it is not a part of the name of the button. }}
    <kbd class="bd-kbd" data-key={{@commandKey}} aria-hidden="true"></kbd>
  </button>
</template>

const Brand: TOC<{ Args: BrandArgs }> = <template>
  <div class="bd-sidebar-brand-row">
    <BrandLink @sidebar={{@sidebar}} @hrefFor={{@hrefFor}} @follow={{@follow}} @size="24" />
    {{#unless @sidebar.isMobile}}
      <@sidebar.Trigger @label="Sidebar" class="bd-sidebar-trigger" />
    {{/unless}}
  </div>
</template>

/** The saved views of the current page, under its link. */
const ItemViews: TOC<{
  Args: {
    sidebar: SidebarBlockParams
    item: NavItem
    hrefFor: DashboardShell['args']['hrefFor']
    follow: DashboardShell['follow']
  }
}> = <template>
  {{#if @item.views.length}}
    <@sidebar.MenuSub class="bd-nav-views">
      {{#each @item.views as |view|}}
        <@sidebar.MenuSubItem>
          <@sidebar.MenuSubButton
            href={{@hrefFor @item.route view.query}}
            data-test-nav-view
            {{on "click" (fn @follow @item.route view.query @sidebar.setOpenMobile)}}
          >
            <span data-test-nav-view-label>{{view.label}}</span>
            <span class="bd-nav-view-count">{{view.count}}</span>
          </@sidebar.MenuSubButton>
        </@sidebar.MenuSubItem>
      {{/each}}
    </@sidebar.MenuSub>
  {{/if}}
</template>

const NavLink: TOC<{
  Args: {
    sidebar: SidebarBlockParams
    item: NavItem
    hrefFor: DashboardShell['args']['hrefFor']
    follow: DashboardShell['follow']
  }
}> = <template>
  <@sidebar.MenuButton
    @as="a"
    @isActive={{@item.active}}
    @tooltip={{@item.label}}
    href={{@hrefFor @item.route}}
    aria-current={{if @item.active "page"}}
    {{testNav @item.id}}
    {{on "click" (fn @follow @item.route undefined @sidebar.setOpenMobile)}}
  >
    <svg class="bd-nav-icon" viewBox="0 0 20 20" aria-hidden="true"><path d={{@item.icon}} /></svg>
    <span>{{@item.label}}</span>
  </@sidebar.MenuButton>
</template>

const Item: TOC<{
  Args: {
    sidebar: SidebarBlockParams
    item: NavItem
    hrefFor: DashboardShell['args']['hrefFor']
    follow: DashboardShell['follow']
  }
}> = <template>
  <@sidebar.MenuItem data-count={{if @item.count "true"}}>
    <NavLink
      @sidebar={{@sidebar}}
      @item={{@item}}
      @hrefFor={{@hrefFor}}
      @follow={{@follow}}
    />
    {{#if @item.count}}
      <@sidebar.MenuBadge role="status" aria-label={{@item.countLabel}} class="bd-nav-count">{{@item.count}}</@sidebar.MenuBadge>
    {{/if}}
    <ItemViews
      @sidebar={{@sidebar}}
      @item={{@item}}
      @hrefFor={{@hrefFor}}
      @follow={{@follow}}
    />
  </@sidebar.MenuItem>
</template>

/** A group of the sidebar. Its label opens and closes it. */
const Group: TOC<{
  Args: {
    sidebar: SidebarBlockParams
    shell: DashboardShell
    group: NavGroup
    rail: boolean
    hrefFor: DashboardShell['args']['hrefFor']
  }
}> = <template>
  <Collapsible
    @name={{concat "nav-" @group.id}}
    @open={{@shell.isGroupOpen @group @rail}}
    @onOpenChange={{fn @shell.setGroupOpen @group.id}}
    @disabled={{or @group.current @rail}}
    class="bd-nav-group"
    as |c|
  >
    <@sidebar.Group>
      <@sidebar.GroupLabel @as="button" class="bd-nav-label" {{c.trigger}}>
        {{@group.label}}
        {{! The number of the pages while the group is closed. In CSS content: it is not in the name. }}
        <span class="bd-nav-pages" data-pages={{@group.items.length}} aria-hidden="true"></span>
        <svg class="bd-nav-chevron" viewBox="0 0 20 20" aria-hidden="true"><path d="m6 8 4 4 4-4" /></svg>
      </@sidebar.GroupLabel>
      <c.Content>
        <@sidebar.GroupContent>
          <@sidebar.Menu>
            {{#each @group.items as |item|}}
              <Item
                @sidebar={{@sidebar}}
                @item={{item}}
                @hrefFor={{@hrefFor}}
                @follow={{@shell.follow}}
              />
            {{/each}}
          </@sidebar.Menu>
        </@sidebar.GroupContent>
      </c.Content>
    </@sidebar.Group>
  </Collapsible>
</template>

const User: TOC<{ Args: { userId: string | undefined; role: string | undefined } }> = <template>
  <span class="bd-user" data-test-user>
    <span class="bd-avatar" aria-hidden="true">{{initial @userId}}</span>
    <span class="bd-user-id">{{@userId}}</span>
    <Badge @variant="secondary">{{@role}}</Badge>
  </span>
</template>

/**
 * The frame of the dashboard (FR-19): the Joinery `AppShell`, fullscreen. The default block goes
 * in `Main`, which is the one part that scrolls. A protected or production environment (`@live`)
 * gets the live banner: the shell header, a solid bar across the sidebar and the page, with
 * `@liveLine` after the name of the environment (FR-10 of the console workspace PRD).
 *
 * The sidebar (FR-20) is the Joinery `Sidebar`. At its top: the brand and the trigger, the
 * environment (E) and the "Search" field, which opens the command menu (⌘K). Then the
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
            <LiveBanner @environment={{@environment}} @line={{@liveLine}} />
          </shell.Header>
        {{/if}}
        <shell.Sidebar @label="Main" class="bd-sidebar" data-state={{s.state}}>
          {{#if s.isMobile}}
            <MobileBar @sidebar={{s}} @hrefFor={{@hrefFor}} @follow={{this.follow}} />
          {{/if}}
          <s.Sidebar
            @collapsible="icon"
            @mobileTitle="Benchdog"
            @mobileDescription="The pages of the dashboard."
            class="bd-sidebar-panel"
          >
            <s.Header class="bd-sidebar-head">
              <Brand @sidebar={{s}} @hrefFor={{@hrefFor}} @follow={{this.follow}} />
              <EnvironmentSelect
                @environment={{@environment}}
                @environments={{@environments}}
                @onChange={{this.change}}
              />
              <CommandField @commandKey={{this.commandKey}} @onOpen={{this.openCommand}} />
            </s.Header>
            <s.Content class="bd-nav">
              {{#let (isRail s.state s.isMobile) as |rail|}}
                {{#each @groups as |group|}}
                  <Group
                    @sidebar={{s}}
                    @shell={{this}}
                    @group={{group}}
                    @rail={{rail}}
                    @hrefFor={{@hrefFor}}
                  />
                {{/each}}
              {{/let}}
            </s.Content>
            <s.Footer class="bd-sidebar-foot">
              <User @userId={{@userId}} @role={{@role}} />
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
