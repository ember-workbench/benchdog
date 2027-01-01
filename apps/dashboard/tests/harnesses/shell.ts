import { click, select, settled, triggerKeyEvent } from '@ember/test-helpers'
import {
  AppShellHarness,
  CollapsibleHarness,
  SidebarHarness,
  type SidebarMenuButtonHarness,
} from '@ember-joinery/test-support'
import { ComponentHarness, Harness, nth, role, testId } from '@harnessed-ts/core'
import type { EnvConfig } from '@harnessed-ts/core'
import { ember } from '@harnessed-ts/ember'

import { DashboardPageHarness } from './observe.ts'

const squash = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim()

/** How the sidebar shows: open or a rail on a desktop, open or closed as a sheet on a phone. */
export type SidebarView = 'expanded' | 'rail' | 'sheet open' | 'sheet closed'

/**
 * The frame of the dashboard (FR-19): the Joinery `<AppShell @name="dashboard">`. The sidebar has
 * the brand, the navigation, the environment and the user. `Main` has the page.
 *
 * The navigation is the Joinery `<SidebarProvider @name="dashboard-nav">` (FR-20): groups by job, an
 * icon rail, collapsible groups and count badges. `nav` is Joinery's `SidebarHarness` of it.
 *
 * It drives the shell with Joinery's `AppShellHarness` (`frame`). That harness of
 * `@ember-joinery/test-support` 1.1.0 is not a Harnessed harness, so this one holds it and gives
 * each reading as a method, for `should`:
 *
 *   const shell = new DashboardShellHarness()
 *   await shell.selectEnvironment('production')
 *   await shell.liveBanner().should.equal('production')
 */
export class DashboardShellHarness extends ComponentHarness {
  /**
   * Joinery's harness of the shell. It looks in the element around the shell, so it works in an
   * app test (`#ember-testing`) and in a Jig story, which renders in its own root.
   */
  get frame(): AppShellHarness {
    const shell = document.querySelector(
      '[data-test-jn="app-shell"][data-test-jn-name="dashboard"]',
    )
    return new AppShellHarness({ name: 'dashboard', within: shell?.parentElement ?? document.body })
  }

  constructor(env: EnvConfig = ember()) {
    super(env)
  }

  /** `true` when the shell fills the window and only its content scrolls. */
  async isFullscreen(): Promise<boolean> {
    return this.frame.isFullscreen
  }

  /** `true` when the shell has the region. */
  async has(region: 'header' | 'sidebar' | 'main' | 'aside' | 'footer'): Promise<boolean> {
    return this.frame.has(region)
  }

  /** The accessible name of the sidebar. */
  async sidebarLabel(): Promise<string> {
    return this.frame.sidebar.getAttribute('aria-label') ?? ''
  }

  /** Joinery's harness of the sidebar in the shell (FR-20). */
  get nav(): SidebarHarness {
    const provider = document.querySelector(
      '[data-test-jn="sidebar"][data-test-jn-name="dashboard-nav"]',
    )
    return new SidebarHarness({
      name: 'dashboard-nav',
      within: provider?.parentElement ?? document.body,
    })
  }

  /** The link of the page `name`, as Joinery's harness of a menu button. */
  private link(name: string): SidebarMenuButtonHarness {
    return this.nav.menuButton(name)
  }

  /** The text of each link of the navigation, in order (not the brand). */
  async navLinks(): Promise<string[]> {
    return this.nav.menuButtonLabels
  }

  /** Clicks the brand of the sidebar. */
  async openBrand(): Promise<void> {
    await this.elementBy(role('link', { name: 'Benchdog' })).click()
  }

  /** Each group: its label, then the links that show in it (none while it is closed). */
  async groups(): Promise<string[]> {
    return this.nav.elements('group').map(group => {
      const label = squash(group.querySelector('[data-sidebar="group-label"]')?.textContent)
      const links = [...group.querySelectorAll('[data-sidebar="menu-button"]')]
        .filter(link => link.checkVisibility())
        .map(link => squash(link.textContent))
      return links.length ? `${label}: ${links.join(', ')}` : label
    })
  }

  private group(label: string): CollapsibleHarness {
    return new CollapsibleHarness({ name: `nav-${label.toLowerCase()}`, within: this.nav.element })
  }

  /** `true` when the group `label` is open, as its label button says (`aria-expanded`). */
  async isGroupOpen(label: string): Promise<boolean> {
    return this.group(label).isOpen
  }

  /**
   * Clicks the label of the group `label`, which opens or closes it. A disabled label (the group
   * of the current page) takes no click, as for a user.
   */
  async toggleGroup(label: string): Promise<void> {
    if ((this.group(label).trigger as HTMLButtonElement).disabled) return
    await this.elementBy(role('button', { name: label })).click()
  }

  /** How the sidebar shows now. */
  async view(): Promise<SidebarView> {
    const nav = this.nav
    if (nav.isMobile) return nav.isOpen ? 'sheet open' : 'sheet closed'
    return nav.state === 'collapsed' && nav.collapsible === 'icon' ? 'rail' : 'expanded'
  }

  /** The name of the trigger that opens and closes the sidebar, or `''` when none shows. */
  async triggerLabel(): Promise<string> {
    const trigger = this.nav.queryPart('trigger')
    return trigger?.checkVisibility() ? squash(trigger.textContent) : ''
  }

  /** Clicks the trigger of the sidebar: "Sidebar" on a desktop, "Menu" on a phone. */
  async toggleSidebar(): Promise<void> {
    const name = this.nav.isMobile ? 'Menu' : 'Sidebar'
    await this.elementBy(role('button', { name })).click()
  }

  /** Presses ⌘B (`meta`) or Ctrl+B. */
  async pressShortcut(meta = false): Promise<void> {
    await this.nav.pressShortcut({ metaKey: meta })
  }

  /** Rests the pointer on the link `name`, and gives its tooltip while it shows, else `''`. */
  async tooltip(name: string): Promise<string> {
    const link = this.link(name)
    await link.hover()
    const text = link.isTooltipShown ? squash(link.tooltipElement?.textContent) : ''
    await link.unhover()
    return text
  }

  /** Each count badge: `<page> <count> (<accessible name>)`. */
  async badges(): Promise<string[]> {
    return this.nav.elements('menu-badge').map(badge => {
      const page = squash(
        badge.closest('[data-sidebar="menu-item"]')?.querySelector('[data-sidebar="menu-button"]')
          ?.textContent,
      )
      return `${page} ${squash(badge.textContent)} (${badge.getAttribute('aria-label') ?? ''})`
    })
  }

  /** What the foot of the sidebar has: `environment` and `user`, when they are in it. */
  async foot(): Promise<string[]> {
    return this.parts(this.nav.elements('footer')[0])
  }

  /** What the top of the sidebar has (FR-10): `environment` and `search`, when they are in it. */
  async top(): Promise<string[]> {
    return this.parts(this.nav.elements('header')[0])
  }

  private parts(root: Element | undefined): string[] {
    return [
      root?.querySelector('[data-test-environment]') ? 'environment' : '',
      root?.querySelector('[data-test-command-field]') ? 'search' : '',
      root?.querySelector('[data-test-user]') ? 'user' : '',
    ].filter(Boolean)
  }

  /** Clicks the "Search" field of the sidebar: it opens the command menu (FR-10). */
  async openCommandField(): Promise<void> {
    const field = this.frame.sidebar.querySelector<HTMLElement>('[data-test-command-field]')
    if (!field) throw new Error('No "Search" field in the sidebar')
    await click(field)
  }

  /** Presses a key on the page, outside of each field, as `E` for the environment. */
  async pressKey(key: string): Promise<void> {
    await triggerKeyEvent(document.body, 'keydown', key)
  }

  /** `true` when the environment select has the focus. */
  async environmentHasFocus(): Promise<boolean> {
    return document.activeElement === this.environmentSelect
  }

  /** The saved views under the link of the current page (FR-10): `<name> <count>`. */
  async views(): Promise<string[]> {
    return [...this.frame.sidebar.querySelectorAll<HTMLElement>('[data-test-nav-view]')].map(view =>
      squash(view.textContent),
    )
  }

  /** Follows the saved view `name`. */
  async openView(name: string): Promise<void> {
    const view = [...this.frame.sidebar.querySelectorAll<HTMLElement>('[data-test-nav-view]')].find(
      element => squash(element.querySelector('[data-test-nav-view-label]')?.textContent) === name,
    )
    if (!view) throw new Error(`No saved view "${name}"`)
    await click(view)
  }

  /**
   * `true` when the live banner runs the full width of the shell, above the sidebar and the page
   * (FR-10), and is a solid bar.
   */
  async bannerSpansShell(): Promise<boolean> {
    if (!this.frame.has('header')) return false
    const banner = this.frame.header.getBoundingClientRect()
    const shell = this.frame.element.getBoundingClientRect()
    const sidebar = this.frame.sidebar.getBoundingClientRect()
    return (
      Math.abs(banner.left - shell.left) < 1 &&
      Math.abs(banner.width - shell.width) < 1 &&
      banner.bottom <= sidebar.top + 1
    )
  }

  /**
   * The path of the Tab key through the sidebar: the name of each element that takes focus, in
   * order. An element that does not show or is disabled is not in it.
   */
  async tabOrder(): Promise<string[]> {
    const root = this.nav.isMobile ? this.nav.panel : this.frame.sidebar
    if (!root) return []
    return [...root.querySelectorAll<HTMLElement>('a[href], button, select, input, [tabindex]')]
      .filter(
        element =>
          element.tabIndex >= 0 &&
          !(element as HTMLButtonElement).disabled &&
          element.checkVisibility({ visibilityProperty: true }),
      )
      .map(element =>
        squash(
          element.getAttribute('aria-label') ??
            (element instanceof HTMLSelectElement
              ? element.closest('label')?.querySelector('.bd-env-label')?.textContent
              : element.textContent),
        ),
      )
  }

  /** The signed-in user: `<initial> <id> <role>`. */
  async user(): Promise<string> {
    return squash(this.frame.sidebar.querySelector('[data-test-user]')?.textContent)
  }

  private get environmentSelect(): HTMLSelectElement {
    const element = this.frame.sidebar.querySelector<HTMLSelectElement>('[data-test-environment]')
    if (!element) throw new Error('No environment select in the sidebar')
    return element
  }

  /** The selected environment. */
  async environment(): Promise<string> {
    return this.environmentSelect.value
  }

  /** The text of the live banner of a protected or production environment, or `''`. */
  async liveBanner(): Promise<string> {
    return this.frame.has('header') ? squash(this.frame.header.textContent) : ''
  }

  /** `true` when Main is the one element that scrolls: the shell and the window do not. */
  async onlyMainScrolls(): Promise<boolean> {
    const main = this.frame.main
    return (
      ['auto', 'scroll'].includes(getComputedStyle(main).overflowY) &&
      getComputedStyle(this.frame.element).overflowY === 'hidden' &&
      main.scrollHeight > main.clientHeight
    )
  }

  /** Scrolls Main by `y` pixels, and gives how far the sidebar moved (0 when it stays). */
  async scrollMain(y: number): Promise<number> {
    const before = this.frame.sidebar.getBoundingClientRect().top
    this.frame.main.scrollTop += y
    await settled()
    return Math.round(this.frame.sidebar.getBoundingClientRect().top - before)
  }

  /** How far Main is scrolled, in pixels. */
  async mainScrollTop(): Promise<number> {
    return Math.round(this.frame.main.scrollTop)
  }

  /** The text of the skip link. */
  async skipLinkLabel(): Promise<string> {
    return this.frame.skipLinkLabel
  }

  /** Follows the skip link. */
  async skipToMain(): Promise<void> {
    await this.frame.skipToMain()
  }

  /** `true` when focus is on Main. */
  async mainHasFocus(): Promise<boolean> {
    return this.frame.mainHasFocus
  }

  /** Picks an environment in the sidebar. */
  async selectEnvironment(name: string): Promise<void> {
    await select(this.environmentSelect, name)
  }

  /** Follows a link of the navigation by its text. */
  async navigate(name: string): Promise<void> {
    await this.link(name).click()
  }

  /** The page in Main. */
  page(): DashboardPageHarness {
    return new DashboardPageHarness(ember())
  }
}
// The shell is the outer Joinery wrapper (`data-test-jn-wrapper`) of the app. A list page has a
// second wrapper in it, the `<Inspector>` of the console workspace, so the first one is the shell.
Harness({ host: nth(testId('jn-wrapper'), 0) })(DashboardShellHarness, undefined as never)
