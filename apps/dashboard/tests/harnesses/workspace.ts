import { ComponentHarness, Harness, role, testId } from '@harnessed-ts/core'
import type { EnvConfig } from '@harnessed-ts/core'
import { ember } from '@harnessed-ts/ember'

const squash = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim()

/**
 * The parts of a list page in the console workspace (WI-9 of the console workspace PRD): the
 * one-line toolbar (`<PageToolbar>`), the query bar with its chips (`<QueryBar>`) and the key
 * footer (`<KeyHints>`), and the relative times (`<RelativeTime>`). Each reading looks in the
 * document, so the harness works in an app test and in a Jig story. Its host is the element with
 * `data-test-workspace`: the work pane of the shell, or the root of a Jig story of these parts.
 *
 *   const page = new WorkspaceHarness()
 *   await page.toolbarTitle().should.equal('Issues')
 *   await page.chip('Regressed 1')
 *   await page.chips().should.eql(['Open 1', '[Regressed 1]'])
 */
export class WorkspaceHarness extends ComponentHarness {
  constructor(env: EnvConfig = ember()) {
    super(env)
  }

  private one<T extends HTMLElement = HTMLElement>(selector: string): T | null {
    return document.querySelector<T>(selector)
  }

  /** The title of the toolbar: the `<h1>`. */
  async toolbarTitle(): Promise<string> {
    return squash(this.one('[data-test-page-toolbar] h1')?.textContent)
  }

  /** The text after the title, such as `· 6 in development`, or `''`. */
  async toolbarSub(): Promise<string> {
    return squash(this.one('[data-test-page-toolbar-sub]')?.textContent)
  }

  /** The name of each link and button in the actions of the toolbar. */
  async toolbarActions(): Promise<string[]> {
    const actions = this.one('[data-test-page-toolbar-actions]')
    return [...(actions?.querySelectorAll<HTMLElement>('a, button') ?? [])].map(element =>
      // `innerText`: a label can have a shorter form that only a phone shows.
      squash(element.getAttribute('aria-label') ?? element.innerText),
    )
  }

  /** The text of the query field. */
  async query(): Promise<string> {
    return this.one<HTMLInputElement>('[data-test-query]')?.value ?? ''
  }

  /** Types `text` in the query field. */
  async type(text: string): Promise<void> {
    await this.elementBy(testId('query')).fill(text)
  }

  /** Each chip: its text, in brackets when it is on (`[Open 2]`). */
  async chips(): Promise<string[]> {
    return [...document.querySelectorAll<HTMLElement>('[data-test-chip]')].map(chip => {
      const text = squash(chip.textContent)
      return chip.getAttribute('aria-pressed') === 'true' ? `[${text}]` : text
    })
  }

  /** Clicks the chip with the text `name`: it turns the chip on, or off when it is on. */
  async chip(name: string): Promise<void> {
    await this.elementBy(role('button', { name })).click()
  }

  /** The text of the key footer, or `''`. */
  async keyHints(): Promise<string> {
    return squash(this.one('[data-test-key-hints]')?.textContent)
  }

  /** Each relative time (`<RelativeTime>`): `<age> (<full time>)` when it has a title. */
  async times(): Promise<string[]> {
    return [...document.querySelectorAll<HTMLElement>('time.bd-time')].map(time =>
      time.title ? `${squash(time.textContent)} (title)` : squash(time.textContent),
    )
  }

  /** The tabs of the page toolbar: their text, in brackets for the selected tab. */
  async pageTabs(): Promise<string[]> {
    return [...document.querySelectorAll<HTMLElement>('[data-test-page-tabs] [role="tab"]')].map(
      tab => {
        const text = squash(tab.textContent)
        return tab.getAttribute('aria-selected') === 'true' ? `[${text}]` : text
      },
    )
  }

  /** Clicks the tab `name` of the page toolbar. */
  async pageTab(name: string): Promise<void> {
    await this.elementBy(role('tab', { name })).click()
  }

  /** The headings of the columns of the first table in `main`, with no empty heading. */
  async columns(): Promise<string[]> {
    const main = this.one('[data-test-jn="app-shell"] main') ?? document.body
    return [...main.querySelectorAll<HTMLElement>('thead th, [role="columnheader"]')]
      .map(th => squash(th.textContent))
      .filter(Boolean)
  }

  /**
   * How the column heads of the first list in `main` look: `sentence` when each head is 12 px, with
   * no capitals and no letter-spacing; else `mixed`. It reads the element that holds the text (the
   * label of a Lattice head), not the cell.
   */
  async headStyle(): Promise<'sentence' | 'mixed'> {
    const main = this.one('[data-test-jn="app-shell"] main') ?? document.body
    const heads = [...main.querySelectorAll<HTMLElement>('thead th, [role="columnheader"]')]
      .filter(head => squash(head.textContent))
      .map(head => head.querySelector<HTMLElement>('.lt-header-label') ?? head)
    if (heads.length === 0) throw new Error('No column heads in main')
    const sentence = (head: HTMLElement) => {
      const { fontSize, letterSpacing, textTransform } = getComputedStyle(head)
      return textTransform === 'none' && letterSpacing === 'normal' && fontSize === '12px'
    }
    return heads.every(sentence) ? 'sentence' : 'mixed'
  }

  /**
   * How the link that starts with `text` in `main` looks: `plain` when it has the colour of the
   * text and no underline (the row name of the boards), else `link`.
   */
  async linkLook(text: string): Promise<'plain' | 'link'> {
    const main = this.one('[data-test-jn="app-shell"] main') ?? document.body
    const link = [...main.querySelectorAll<HTMLElement>('a')].find(a =>
      squash(a.textContent).startsWith(text),
    )
    if (!link) throw new Error(`No link "${text}…" in main`)
    const probe = document.createElement('span')
    probe.style.color = 'var(--foreground)'
    link.parentElement!.append(probe)
    const foreground = getComputedStyle(probe).color
    probe.remove()
    const style = getComputedStyle(link)
    const plain = style.color === foreground && !style.textDecorationLine.includes('underline')
    return plain ? 'plain' : 'link'
  }

  /** The text of each element with a `data-test-<id>` attribute. */
  async texts(id: string): Promise<string[]> {
    return [...document.querySelectorAll<HTMLElement>(`[data-test-${id}]`)].map(element =>
      squash(element.textContent),
    )
  }

  /** The `title` of each element with a `data-test-<id>` attribute. */
  async titles(id: string): Promise<string[]> {
    return [...document.querySelectorAll<HTMLElement>(`[data-test-${id}]`)].map(
      element => element.title,
    )
  }

  /** The text of each cell of the row with `data-test-<attr>="<id>"`. */
  async cells(attr: string, id: string): Promise<string[]> {
    const row = this.one(`[data-test-${attr}="${id}"]`)
    if (!row) throw new Error(`No row ${attr}=${id}`)
    return [...row.querySelectorAll<HTMLElement>('td, [role="gridcell"]')].map(td =>
      squash(td.textContent),
    )
  }

  /**
   * How far the list starts from the left edge of `main`, in pixels: 0 when the list fills the
   * width between the sidebar and the inspector (FR-10).
   */
  async listInset(): Promise<number> {
    const main = this.one('[data-test-jn="app-shell"] main')
    const list = main?.querySelector<HTMLElement>('[role="grid"], table')
    if (!main || !list) throw new Error('No list in main')
    return Math.round(list.getBoundingClientRect().left - main.getBoundingClientRect().left)
  }
}
Harness({ host: testId('workspace') })(WorkspaceHarness, undefined as never)
