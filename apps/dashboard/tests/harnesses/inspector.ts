import { click, fillIn, settled, triggerKeyEvent } from '@ember/test-helpers'
import { InspectorHarness } from '@ember-joinery/test-support'
import { ComponentHarness, Harness, role, testId } from '@harnessed-ts/core'
import type { EnvConfig } from '@harnessed-ts/core'
import { ember } from '@harnessed-ts/ember'

/** `true` when an element between `e` and `pane` scrolls or clips its content on the x axis. */
function inScroller(e: HTMLElement, pane: Element): boolean {
  for (let p = e.parentElement; p && p !== pane; p = p.parentElement)
    if (getComputedStyle(p).overflowX !== 'visible') return true
  return false
}

const squash = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim()

/**
 * The list and its inspector on a list page (the console workspace PRD, FR-1 to FR-3): the
 * Joinery `<Inspector @name="list">` of `<ListInspector>`.
 *
 *   const inspector = new ListInspectorHarness()
 *   await inspector.title().should.equal('TypeError No user')
 *   await inspector.press('Escape')
 *   await inspector.isOpen().should.be.false()
 */
export class ListInspectorHarness extends ComponentHarness {
  constructor(env: EnvConfig = ember()) {
    super(env)
  }

  /**
   * Joinery's harness of the inspector. It looks in the element around the inspector, so it works
   * in an app test and in a Jig story, which renders in its own root.
   */
  private get joinery(): InspectorHarness {
    const root = document.querySelector('[data-test-jn="inspector"][data-test-jn-name="list"]')
    return new InspectorHarness({ name: 'list', within: root?.parentElement ?? document.body })
  }

  /** `true` while the pane (or its sheet, on a phone) is open. */
  async isOpen(): Promise<boolean> {
    return document.querySelector('[data-test-jn="inspector"][data-test-jn-name="list"]')
      ? this.joinery.isOpen
      : false
  }

  /** `true` when the pane is a sheet: the window is narrower than 768 px. */
  async isSheet(): Promise<boolean> {
    return this.joinery.isCompact
  }

  /** The accessible name of the pane. */
  async label(): Promise<string> {
    return this.joinery.label
  }

  /** The text of the pane's title, or `''` while it is closed. */
  async title(): Promise<string> {
    return (await this.isOpen()) ? squash(this.joinery.title) : ''
  }

  /** The badge of the header (`<InspectorHeader @badge>`), or `''`. */
  async badge(): Promise<string> {
    return squash(this.joinery.pane?.querySelector('[data-test-inspector-badge]')?.textContent)
  }

  /** The tabs of the header: their text, in brackets for the selected tab (`[Overview]`). */
  async tabs(): Promise<string[]> {
    return [...(this.joinery.pane?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])].map(
      tab => {
        const text = squash(tab.textContent)
        return tab.getAttribute('aria-selected') === 'true' ? `[${text}]` : text
      },
    )
  }

  /** Clicks the tab `name`. */
  async selectTab(name: string): Promise<void> {
    await this.elementBy(role('tab', { name })).click()
  }

  /** The name of each button and link in the header: the icons and the actions. */
  async headerControls(): Promise<string[]> {
    const header = this.joinery.pane?.querySelector('[data-test-inspector-header]')
    return [...(header?.querySelectorAll<HTMLElement>('a, button:not([role="tab"])') ?? [])].map(
      element => squash(element.getAttribute('aria-label') ?? element.textContent),
    )
  }

  /** The text of the element with `data-test-<id>` in the pane, or `''`. */
  async textOf(id: string): Promise<string> {
    return squash(this.joinery.pane?.querySelector(`[data-test-${id}]`)?.textContent)
  }

  /**
   * The elements in the pane that are wider than the pane: a field or a row that the pane cuts
   * off. Each is `<tag>.<first class>`. None is `[]`.
   */
  async overflows(): Promise<string[]> {
    const pane = this.joinery.pane
    if (!pane) return []
    const right = pane.getBoundingClientRect().right + 1
    return [...pane.querySelectorAll<HTMLElement>('*')]
      .filter(e => e.checkVisibility() && e.getBoundingClientRect().right > right)
      .filter(e => !inScroller(e, pane))
      .map(e => `${e.tagName.toLowerCase()}.${e.classList[0] ?? ''}`)
  }

  /** The accessible name of the image (`role="img"`) with `data-test-<id>` in the pane, or `''`. */
  async imageOf(id: string): Promise<string> {
    return this.joinery.pane?.querySelector(`[data-test-${id}]`)?.getAttribute('aria-label') ?? ''
  }

  /** `true` when the list (the content of the inspector) is in the DOM and shows. */
  async listShows(): Promise<boolean> {
    return this.joinery.content.checkVisibility()
  }

  /** Clicks the link or button `name` in the pane. */
  async clickInPane(name: string): Promise<void> {
    const target = [...(this.joinery.pane?.querySelectorAll<HTMLElement>('a, button') ?? [])].find(
      element =>
        squash(element.textContent) === name || element.getAttribute('aria-label') === name,
    )
    if (!target) throw new Error(`No "${name}" in the inspector`)
    await click(target)
  }

  /**
   * Presses a key in the list, as a user does with the focus there: `Escape`, `J`, `K`. `Enter`
   * goes to the pane, where it opens the full page.
   */
  async press(key: 'Escape' | 'J' | 'K' | 'Enter'): Promise<void> {
    const target =
      key === 'Enter'
        ? this.joinery.pane
        : (this.joinery.content.querySelector<HTMLElement>('[role="grid"]') ?? this.joinery.content)
    if (!target) throw new Error(`No target for ${key}`)
    await triggerKeyEvent(target, 'keydown', key)
    await settled()
  }
}

/**
 * The command menu of the shell (FR-4): the Joinery `<CommandDialog>` that ⌘K opens.
 *
 *   const menu = new CommandMenuHarness()
 *   await menu.open()
 *   await menu.search('trac')
 *   await menu.choose()
 */
export class CommandMenuHarness extends ComponentHarness {
  constructor(env: EnvConfig = ember()) {
    super(env)
  }

  private get dialog(): HTMLElement | null {
    return document.querySelector(
      '[data-test-jn="command-dialog"][data-state="open"], .jn-command-dialog',
    )
  }

  /** Presses ⌘K (Ctrl+K) on the page. */
  async open(meta = true): Promise<void> {
    await triggerKeyEvent(
      document.body,
      'keydown',
      'K',
      meta ? { metaKey: true } : { ctrlKey: true },
    )
  }

  async isOpen(): Promise<boolean> {
    return Boolean(document.querySelector('.jn-command-dialog'))
  }

  /** Types in the search field of the menu. */
  async search(text: string): Promise<void> {
    const input = document.querySelector<HTMLInputElement>('.jn-command-dialog input')
    if (!input) throw new Error('The command menu is not open')
    await fillIn(input, text)
  }

  /** The text of each item that shows, by group: `<group>: <item>`. */
  async items(): Promise<string[]> {
    return [...document.querySelectorAll<HTMLElement>('.jn-command-dialog [cmdk-item]')]
      .filter(item => item.checkVisibility())
      .map(item => {
        const group = item.closest('[cmdk-group]')?.querySelector('[cmdk-group-heading]')
        return `${squash(group?.textContent)}: ${squash(item.textContent)}`
      })
  }

  /** Presses Enter in the search field: it runs the item that is active. */
  async choose(): Promise<void> {
    const input = document.querySelector<HTMLInputElement>('.jn-command-dialog input')
    if (!input) throw new Error('The command menu is not open')
    await triggerKeyEvent(input, 'keydown', 'Enter')
    await settled()
  }
}

Harness({ host: testId('list-inspector') })(ListInspectorHarness, undefined as never)
Harness({ host: testId('jn-wrapper') })(CommandMenuHarness, undefined as never)
