// The harnesses of the trace view (Phase 31d, the code links PRD).
import { ComponentHarness, Harness, label, role, testId } from '@harnessed-ts/core'
import {
  click,
  doubleClick,
  fillIn,
  focus,
  settled,
  triggerEvent,
  triggerKeyEvent,
} from '@ember/test-helpers'
import type { EnvConfig, Selector } from '@harnessed-ts/core'
import { GridHarness } from '@ember-lattice/test-support'
import { ListInspectorHarness } from './inspector.ts'

type HarnessClass = abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown
const host = (selector: Selector) => (Class: HarnessClass) =>
  Harness({ host: selector })(Class, undefined as never)

const squash = (text: string) => text.replace(/\s+/g, ' ').trim()

/** The text of each row of the grid in view, the cells joined by a space, with the time as `<time>`. */
const timedRows = (grid: string, timeColumn: string): string[] =>
  [...document.querySelectorAll(`[role=grid][aria-label="${grid}"] [role=row][data-row-id]`)].map(
    r =>
      squash(
        [...r.querySelectorAll('[role=gridcell]')]
          .map(c =>
            c.getAttribute('data-column-id') === timeColumn ? '<time>' : (c.textContent ?? ''),
          )
          .join(' '),
      ),
  )

/** The column ids of the first row of the grid with the name, in order. */
const columnIds = (grid: string): string[] => {
  const row = document.querySelector(`[role=grid][aria-label="${grid}"] [role=row][data-row-id]`)
  return [...(row?.querySelectorAll('[role=gridcell]') ?? [])].map(
    c => c.getAttribute('data-column-id') ?? '',
  )
}

/** `<StackView>`: the frames of an error, with code links and the backend causes (FR-16). */
export class StackViewHarness extends ComponentHarness {
  // No `settled()` in the reads: a Jig play waits for itself in `settled()`. The tests read after
  // `visit` and `click`, which settle.
  #root(): Element {
    const roots = document.querySelectorAll('[data-test-stack-view]')
    const root = roots[0]
    if (!root) throw new Error('No stack view')
    return root
  }

  /** The pressed mode: `In app`, `All frames` or `Raw`. */
  async mode(): Promise<string> {
    return squash(
      this.#root().querySelector('[data-test-stack-modes] [aria-pressed="true"]')?.textContent ??
        '',
    )
  }

  async setMode(mode: string): Promise<void> {
    const button = [
      ...this.#root().querySelectorAll<HTMLElement>('[data-test-stack-modes] button'),
    ].find(b => squash(b.textContent ?? '') === mode)
    if (!button) throw new Error(`No mode ${mode}`)
    await click(button)
  }

  #frames(scope: Element): string[] {
    return [...scope.querySelectorAll('[data-test-frame]')].map(f =>
      f.hasAttribute('data-library')
        ? squash(f.querySelector('[data-test-frame-summary]')?.textContent ?? '')
        : squash(
            [
              f.querySelector('[data-test-frame-function]')?.textContent,
              f.querySelector('[data-test-code-path]')?.textContent,
              f.querySelector('[data-test-in-app]') ? 'in app' : '',
            ]
              .filter(Boolean)
              .join(' '),
          ),
    )
  }

  /** The frames of the error: `<function> <path>:<line> in app`, or `N frames in <libraries>`. */
  async frames(): Promise<string[]> {
    return this.#frames(this.#root().querySelector('[data-test-stack-frames]') ?? this.#root())
  }

  /** The line numbers of the open context lines, with `hit` on the line of the frame. */
  async context(): Promise<string[]> {
    return [
      ...this.#root().querySelectorAll('[data-test-stack-frames] [data-test-context-line]'),
    ].map(l => `${l.getAttribute('data-line')}${l.hasAttribute('data-hit') ? ' hit' : ''}`)
  }

  /** The titles of the backend causes. */
  async causeTitles(): Promise<string[]> {
    return [...this.#root().querySelectorAll('[data-test-cause-title]')].map(c =>
      squash(c.textContent ?? ''),
    )
  }

  /** The frames of the first cause. */
  async causeFrames(): Promise<string[]> {
    const cause = this.#root().querySelector('[data-test-cause]')
    return cause ? this.#frames(cause) : []
  }

  #frameOf(fn: string): Element {
    const frame = [...this.#root().querySelectorAll('[data-test-frame]')].find(
      f => squash(f.querySelector('[data-test-frame-function]')?.textContent ?? '') === fn,
    )
    if (!frame) throw new Error(`No frame ${fn}`)
    return frame
  }

  /** The repository host link of the first frame of the function, or `''`. */
  async hostLink(fn: string): Promise<string> {
    return this.#frameOf(fn).querySelector('[data-test-host-link]')?.getAttribute('href') ?? ''
  }

  /** The editor link of the first frame of the function, or `''`. */
  async editorLink(fn: string): Promise<string> {
    return this.#frameOf(fn).querySelector('[data-test-editor-link]')?.getAttribute('href') ?? ''
  }

  /** The text of the Raw mode. */
  async raw(): Promise<string> {
    return this.#root().querySelector('[data-test-stack-raw]')?.textContent ?? ''
  }
}
host(role('region', { name: 'Stack trace' }))(StackViewHarness)

/** The issue page: the stack view of the newest event, and the Code links box (FR-15, FR-16). */
export class IssuePageHarness extends ComponentHarness {
  stack(): StackViewHarness {
    return this.childHarness(StackViewHarness)
  }

  /** The lines of the Code links box: `Repository github.com/alder/shop`, … */
  async codeLinks(): Promise<string[]> {
    await settled()
    return [...document.querySelectorAll('[data-test-code-links] [data-test-code-fact]')].map(f =>
      squash(f.textContent ?? ''),
    )
  }

  async setEditorFolder(folder: string): Promise<void> {
    await this.elementBy(label('Editor folder')).fill(folder)
  }
}
host(role('main'))(IssuePageHarness)

/** `<SpanPanel>`: the selected span, with the tabs Overview, Attributes, Errors and Logs (FR-5). */
export class SpanPanelHarness extends ComponentHarness {
  async name(): Promise<string> {
    return squash(await this.elementBy(role('heading', { level: 2 })).text())
  }

  /** The line under the name: the service, the kind, the duration, the start and the status. */
  async summary(): Promise<string> {
    return squash(await this.elementBy(testId('span-summary')).text())
  }

  /** The tab names with their counts: `Errors 1`. */
  async tabs(): Promise<string[]> {
    return (await this.elementBy(role('tab')).texts()).map(squash)
  }

  async open(tab: string): Promise<void> {
    await this.elementBy(role('tab', { name: new RegExp(`^${tab}`) })).click()
  }

  /** The headings of the sections of the open tab. */
  async sections(): Promise<string[]> {
    return (await this.elementBy(role('heading', { level: 3 })).texts()).map(squash)
  }

  /** The code origin: `<function> <file>:<line>`, or `''`. */
  async origin(): Promise<string> {
    const origin = this.elementBy(testId('span-origin'))
    return (await origin.count()) ? squash(await origin.text()) : ''
  }

  /** The host link of the code origin, or `''`. */
  async originLink(): Promise<string> {
    await settled()
    return (
      document
        .querySelector('[data-test-span-origin] [data-test-host-link]')
        ?.getAttribute('href') ?? ''
    )
  }

  stack(): StackViewHarness {
    return this.childHarness(StackViewHarness)
  }

  /** The exception: `<type>: <message>`, or `''`. */
  async exception(): Promise<string> {
    const exception = this.elementBy(testId('span-exception'))
    return (await exception.count()) ? squash(await exception.text()) : ''
  }

  /** The logs of the span: `<level> <text>`. */
  async logs(): Promise<string[]> {
    return (await this.elementBy(testId('span-log')).texts()).map(squash)
  }

  /** The attribute groups in order: `<group>: <key>=<value>, …`. */
  async attributeGroups(): Promise<string[]> {
    const groups = new Map<string, string[]>()
    for (const row of await this.elementBy(testId('attribute')).all()) {
      const group = (await row.attribute('data-test-attribute')) ?? ''
      const key = (await row.attribute('data-key')) ?? ''
      const value = squash(await row.text())
        .slice(key.length)
        .trim()
      groups.set(group, [...(groups.get(group) ?? []), `${key}=${value}`])
    }
    return [...groups].map(([group, pairs]) => `${group}: ${pairs.join(', ')}`)
  }
}
host(role('complementary', { name: 'Span' }))(SpanPanelHarness)

/** `<FlameGraph>`: one button for each span bar, in rows by depth (FR-2, DEC-8). */
export class FlameGraphHarness extends ComponentHarness {
  #bar(name: string, service?: string): HTMLElement {
    const bars = [...document.querySelectorAll<HTMLElement>('[data-test-flame-bar]')]
    const bar = bars.find(
      b => b.dataset.testFlameBar === name && (!service || b.dataset.service === service),
    )
    if (!bar) throw new Error(`No bar "${name}" in the flame graph`)
    return bar
  }

  async rowCount(): Promise<number> {
    return Number(await this.elementBy(testId('flame-rows')).attribute('data-rows'))
  }

  /** The bars in tree order: `<row> <name> <start ms>-<end ms>`. Merged bars are `<row> N small spans`. */
  async bars(): Promise<string[]> {
    await settled()
    return [...document.querySelectorAll<HTMLElement>('[data-test-flame-bar]')].map(b =>
      b.dataset.merged
        ? `${Number(b.dataset.depth) + 1} ${b.dataset.testFlameBar}`
        : `${Number(b.dataset.depth) + 1} ${b.dataset.testFlameBar} ${b.dataset.start}-${b.dataset.end}`,
    )
  }

  /** The names of the bars that are not dimmed, in tree order. */
  async undimmed(): Promise<string[]> {
    await settled()
    return [...document.querySelectorAll<HTMLElement>('[data-test-flame-bar]:not([data-dim])')].map(
      b => b.dataset.testFlameBar ?? '',
    )
  }

  /** The time range of the axis: `0 ms – 1.05 s`. */
  async axis(): Promise<string> {
    return squash(await this.elementBy(testId('flame-range')).text())
  }

  async click(name: string): Promise<void> {
    await click(this.#bar(name))
  }

  async zoomTo(name: string): Promise<void> {
    await doubleClick(this.#bar(name))
  }

  async focus(name: string, service?: string): Promise<void> {
    await focus(this.#bar(name, service))
  }

  /** Presses a key on the bar with the focus, or on the graph. */
  async press(key: string): Promise<void> {
    const target = document.activeElement?.closest('[data-test-flame-rows]')
      ? document.activeElement
      : this.#graph()
    await triggerKeyEvent(target as Element, 'keydown', key)
  }

  /** The accessible name of the bar with the focus (its text, with the hidden parts), or `''`. */
  async focused(): Promise<string> {
    await settled()
    return squash(document.activeElement?.textContent ?? '')
  }

  #graph(): HTMLElement {
    const graph = document.querySelector<HTMLElement>('[data-test-flame-rows]')
    if (!graph) throw new Error('No flame graph')
    return graph
  }
}
host(role('group', { name: 'Flame graph' }))(FlameGraphHarness)

/** The waterfall of the trace page (FR-3): the rows of the spans in tree order. */
export class WaterfallViewHarness extends ComponentHarness {
  /** The names of the rows in view, in order. */
  async names(): Promise<string[]> {
    await settled()
    return [...document.querySelectorAll('.bd-waterfall-row')].map(r =>
      squash(r.querySelector('.bd-waterfall-pick, .bd-waterfall-name .bd-mono')?.textContent ?? ''),
    )
  }

  /** The names of the rows on the critical path. */
  async critical(): Promise<string[]> {
    await settled()
    return [...document.querySelectorAll('.bd-waterfall-row')]
      .filter(r => r.querySelector('[data-crit]'))
      .map(r => squash(r.querySelector('.bd-waterfall-pick')?.textContent ?? ''))
  }

  async axis(): Promise<string> {
    return squash(await this.elementBy(testId('waterfall-axis')).text())
  }

  /** Collapses or expands the first span with the name. */
  async toggle(name: string): Promise<void> {
    const button = document.querySelector<HTMLElement>(`[data-test-toggle-span="${name}"]`)
    if (!button) throw new Error(`No toggle for "${name}"`)
    await click(button)
  }

  /** `3 hidden` for each collapsed row. */
  async hiddenCounts(): Promise<string[]> {
    return (await this.elementBy(testId('hidden-count')).texts()).map(t =>
      squash(t).replace(/^· /, ''),
    )
  }

  async collapseAll(): Promise<void> {
    await this.elementBy(role('button', { name: 'Collapse all' })).click()
  }

  async expandAll(): Promise<void> {
    await this.elementBy(role('button', { name: 'Expand all' })).click()
  }
}
host(role('region', { name: 'Trace waterfall' }))(WaterfallViewHarness)

/** The span list of the trace page (FR-4): a Lattice grid. */
export class SpanListHarness extends GridHarness {
  /** The text of each row, the cells joined by a space. */
  async rowTexts(): Promise<string[]> {
    await settled()
    return [
      ...document.querySelectorAll('[role=grid][aria-label="Span list"] [role=row][data-row-id]'),
    ].map(r =>
      squash([...r.querySelectorAll('[role=gridcell]')].map(c => c.textContent ?? '').join(' ')),
    )
  }

  /** Clicks the row whose text starts with `text`. */
  async clickRow(text: string): Promise<void> {
    await settled()
    const row = [
      ...document.querySelectorAll<HTMLElement>(
        '[role=grid][aria-label="Span list"] [role=row][data-row-id]',
      ),
    ].find(r =>
      squash(
        [...r.querySelectorAll('[role=gridcell]')].map(c => c.textContent ?? '').join(' '),
      ).startsWith(text),
    )
    if (!row) throw new Error(`No span list row "${text}"`)
    await click(row.querySelector<HTMLElement>('[role=gridcell]')!)
  }
}
host(role('grid', { name: 'Span list' }))(SpanListHarness)

/** The trace page: the header, the legend, the view and the span panel (FR-1 to FR-5). */
export class TraceViewHarness extends ComponentHarness {
  async title(): Promise<string> {
    return squash(await this.elementBy(role('heading', { level: 1 })).text())
  }

  async titleService(): Promise<string> {
    return squash(await this.elementBy(testId('trace-service')).text())
  }

  async status(): Promise<string> {
    return squash(await this.elementBy(testId('trace-status')).text())
  }

  /** The facts of the header: `1.05 s total`, `15 spans`, `Release 1.2 (3f9a2c1)`, … */
  async facts(): Promise<string[]> {
    return (await this.elementBy(testId('trace-fact')).texts()).map(squash)
  }

  /** The link of the commit of the release, or `''`. */
  async commitLink(): Promise<string> {
    const link = this.elementBy(testId('trace-commit'))
    return (await link.count()) ? ((await link.attribute('href')) ?? '') : ''
  }

  /** The service legend: `<service> <percent>%`, the most exec time first. */
  async legend(): Promise<string[]> {
    return (await this.elementBy(testId('legend-key')).texts()).map(squash)
  }

  /** Selects the first span with the name in the view: a flame bar or a waterfall row. */
  async pick(name: string): Promise<void> {
    await settled()
    const span = [
      ...document.querySelectorAll<HTMLElement>('[data-test-flame-bar], [data-test-pick-span]'),
    ].find(e => (e.dataset.testFlameBar ?? e.dataset.testPickSpan) === name)
    if (!span) throw new Error(`No span "${name}" in the view`)
    await click(span)
  }

  panel(): SpanPanelHarness {
    return this.childHarness(SpanPanelHarness)
  }

  waterfall(): WaterfallViewHarness {
    return this.childHarness(WaterfallViewHarness)
  }

  spanList(): SpanListHarness {
    return this.childHarness(SpanListHarness)
  }

  flame(): FlameGraphHarness {
    return this.childHarness(FlameGraphHarness)
  }

  /** The pressed button of the view switch. */
  async viewName(): Promise<string> {
    await settled()
    const pressed = document.querySelector('[data-test-trace-views] [aria-pressed="true"]')
    return squash(pressed?.textContent ?? '')
  }

  /** The buttons of the view switch, in order. */
  async views(): Promise<string[]> {
    return [...document.querySelectorAll('[data-test-trace-views] button')].map(b =>
      squash(b.textContent ?? ''),
    )
  }

  async showView(name: string): Promise<void> {
    await this.elementBy(role('button', { name })).click()
  }

  /** Types in "Find a span". */
  async find(text: string): Promise<void> {
    await this.elementBy(label('Find a span')).fill(text)
  }

  /** `3 of 15 spans`, or `''` with no search. */
  async matchCount(): Promise<string> {
    const count = this.elementBy(testId('match-count'))
    return (await count.count()) ? squash(await count.text()) : ''
  }

  async errorsOnly(on = true): Promise<void> {
    const box = this.elementBy(label('Errors only'))
    if (on) await box.check()
    else await box.uncheck()
  }

  async criticalPath(on = true): Promise<void> {
    const box = this.elementBy(label('Critical path'))
    if (on) await box.check()
    else await box.uncheck()
  }
}
host(role('region', { name: 'Trace' }))(TraceViewHarness)

/** The Logs page: the grid with the Code column, the search and the detail panel (FR-17). */
export class LogsPageHarness extends ComponentHarness {
  #cells(column: string): HTMLElement[] {
    return [
      ...document.querySelectorAll<HTMLElement>(
        `[role=grid][aria-label="Logs"] [role=gridcell][data-column-id="${column}"]`,
      ),
    ]
  }

  /** The text of each cell of the Code column, in the rows in view. */
  async codeColumn(): Promise<string[]> {
    await settled()
    return this.#cells('code').map(c => squash(c.textContent ?? ''))
  }

  /** The host link of the Code cell with the text. */
  async codeLink(text: string): Promise<string> {
    await settled()
    const cell = this.#cells('code').find(c => squash(c.textContent ?? '') === text)
    return cell?.querySelector('[data-test-host-link]')?.getAttribute('href') ?? ''
  }

  /** The messages of the rows in view, newest first. */
  async messages(): Promise<string[]> {
    await settled()
    if (!document.querySelector('[role=grid][aria-label="Logs"]')) return []
    return this.#cells('message').map(c => squash(c.textContent ?? ''))
  }

  /** Opens the detail of the record with the message. */
  async open(message: string): Promise<void> {
    await settled()
    const cell = this.#cells('message').find(c => squash(c.textContent ?? '') === message)
    if (!cell) throw new Error(`No log "${message}"`)
    await click(cell)
  }

  async detailTitle(): Promise<string> {
    return squash(await this.elementBy(testId('log-title')).text())
  }

  async writtenBy(): Promise<string> {
    return squash(await this.elementBy(testId('written-by')).text())
  }

  async detailFacts(): Promise<string[]> {
    return (await this.elementBy(testId('log-fact')).texts()).map(squash)
  }

  /** The span link: `<text>|<href>`. */
  async spanLink(): Promise<string> {
    await settled()
    const link = document.querySelector('[data-test-log-span]')
    return link
      ? `${squash(link.textContent ?? '')}|${(link.getAttribute('href') ?? '').replace(/^#/, '')}`
      : ''
  }

  /** The attributes of the record: `<key>=<value>`. */
  async attributes(): Promise<string[]> {
    await settled()
    return [...document.querySelectorAll('[data-test-log-attribute]')].map(
      a =>
        `${a.getAttribute('data-test-log-attribute')}=${squash(a.querySelector('dd')?.textContent ?? '')}`,
    )
  }

  /** The column ids of the grid, in order. */
  async columns(): Promise<string[]> {
    await settled()
    return columnIds('Logs')
  }

  /** Each row of the grid in view, with the time as `<time>`. */
  async rows(): Promise<string[]> {
    await settled()
    return timedRows('Logs', 'time')
  }

  /** Clicks the message of the record: it shows in the inspector (FR-1 of the console PRD). */
  async select(message: string): Promise<void> {
    await this.elementBy(role('link', { name: message })).click()
  }

  /** The JSON of the record in the inspector. */
  async json(): Promise<string> {
    return (await this.elementBy(testId('log-json')).text()).trim()
  }

  /** The text of each link under "Linked" in the inspector. */
  async linked(): Promise<string[]> {
    await settled()
    return [...document.querySelectorAll('[data-test-log-linked] a')].map(a =>
      squash(a.textContent ?? ''),
    )
  }

  async search(text: string): Promise<void> {
    await this.elementBy(label('Text')).fill(text)
    await this.elementBy(role('button', { name: 'Search' })).click()
  }
}
host(role('main'))(LogsPageHarness)

/** The Code page (FR-18): the files, the lines of a file and the selected line. */
export class CodePageHarness extends ComponentHarness {
  async heading(): Promise<string> {
    return squash(await this.elementBy(role('heading', { level: 1 })).text())
  }

  #rows(grid: string): string[] {
    return [
      ...document.querySelectorAll(`[role=grid][aria-label="${grid}"] [role=row][data-row-id]`),
    ].map(r =>
      squash([...r.querySelectorAll('[role=gridcell]')].map(c => c.textContent ?? '').join(' ')),
    )
  }

  /** The files: `<file> <service> <errors> <spans> <logs>`. */
  async files(): Promise<string[]> {
    await settled()
    return this.#rows('Files')
  }

  /** The lines of the file: `<line> <function> <spans> <p95> <errors> <logs by level>`. */
  async lines(): Promise<string[]> {
    await settled()
    return this.#rows('Lines')
  }

  /** Clicks the file: it shows in the inspector (FR-1 of the console PRD). */
  async selectFile(file: string): Promise<void> {
    await settled()
    const link = [...document.querySelectorAll<HTMLElement>('[data-test-code-file]')].find(
      l => l.getAttribute('data-test-code-file') === file,
    )
    if (!link) throw new Error(`No file ${file}`)
    await click(link)
  }

  /** Selects the file, then shows its lines with "Open the file" in the inspector. */
  async openFile(file: string): Promise<void> {
    await this.selectFile(file)
    await new ListInspectorHarness(this._env).clickInPane('Open the file')
  }

  async selectLine(line: number): Promise<void> {
    await settled()
    const link = document.querySelector<HTMLElement>(`[data-test-code-line="${line}"]`)
    if (!link) throw new Error(`No line ${line}`)
    await click(link)
  }

  /** The command that gives the same data. */
  async command(): Promise<string> {
    return squash(await this.elementBy(testId('code-command')).text())
  }

  /** The links of the selected line: `<text>|<route>`. */
  async lineLinks(): Promise<string[]> {
    return [...document.querySelectorAll('[data-test-line-issue] a, [data-test-line-links] a')].map(
      a =>
        `${squash(a.textContent ?? '')}|${(a.getAttribute('href') ?? '').replace(/^#/, '').replace(/\?.*$/, '')}`,
    )
  }

  /** The line numbers of the context lines of the selected line, with `hit`. */
  async context(): Promise<string[]> {
    return [...document.querySelectorAll('[data-test-line-detail] [data-test-context-line]')].map(
      l => `${l.getAttribute('data-line')}${l.hasAttribute('data-hit') ? ' hit' : ''}`,
    )
  }

  async empty(): Promise<string> {
    return squash(await this.elementBy(testId('code-empty')).text())
  }

  async setRange(label: string): Promise<void> {
    await this.elementBy(role('button', { name: label })).click()
  }

  /** The pressed button of the Files and Lines toggle. */
  async mode(): Promise<string> {
    return squash(
      document.querySelector('[data-test-code-mode] [aria-pressed="true"]')?.textContent ?? '',
    )
  }

  /** Presses `Files` or `Lines`. */
  async setMode(mode: 'Files' | 'Lines'): Promise<void> {
    await this.elementBy(role('button', { name: mode })).click()
  }
}
host(role('main'))(CodePageHarness)

/** The Alerts page: the rules and the channels (FR-6 of the console PRD). */
export class AlertsPageHarness extends ComponentHarness {
  /** The headings of the lists, with their counts: `Rules · 2`. */
  async headings(): Promise<string[]> {
    return (await this.elementBy(role('heading', { level: 2 })).texts()).map(squash)
  }

  /** The text of each cell of the column of the grid, in the rows in view. */
  async column(grid: string, column: string): Promise<string[]> {
    await settled()
    return [
      ...document.querySelectorAll(
        `[role=grid][aria-label="${grid}"] [role=gridcell][data-column-id="${column}"]`,
      ),
    ].map(c => squash(c.textContent ?? ''))
  }
}
host(role('main'))(AlertsPageHarness)

/** The traces list (FR-10): one search field, range buttons, facets, a histogram and a grid. */
export class TracesListHarness extends ComponentHarness {
  /** Each row of the grid in view, with the start as `<time>`. The time bar has no text. */
  async rows(): Promise<string[]> {
    await settled()
    return timedRows('Traces', 'start')
  }

  /** The column ids of the grid, in order. */
  async columns(): Promise<string[]> {
    await settled()
    return columnIds('Traces')
  }

  /** `true` when the "Errors only" chip is on. */
  async errorsOnly(): Promise<boolean> {
    return (
      (await this.elementBy(role('button', { name: 'Errors only' })).attribute('aria-pressed')) ===
      'true'
    )
  }

  async toggleErrorsOnly(): Promise<void> {
    await this.elementBy(role('button', { name: 'Errors only' })).click()
  }

  /** `true` while the facets menu is open. */
  async facetsShown(): Promise<boolean> {
    return document.querySelector<HTMLDetailsElement>('[data-test-facets-menu]')?.open ?? false
  }

  async openFacets(): Promise<void> {
    await this.elementBy(testId('facets-toggle')).click()
  }

  /** Clicks the root span of a trace: the trace shows in the inspector (FR-1 of the console PRD). */
  async select(rootName: string): Promise<void> {
    await settled()
    const link = [...document.querySelectorAll<HTMLElement>('[data-test-root-name]')].find(
      l => l.textContent?.trim() === rootName,
    )
    if (!link) throw new Error(`No trace ${rootName}`)
    await click(link)
  }

  /** The name of the time bar of the trace with the root span. */
  async timeBar(rootName: string): Promise<string> {
    await settled()
    const row = [
      ...document.querySelectorAll('[role=grid][aria-label="Traces"] [role=row][data-row-id]'),
    ].find(r => r.querySelector('[data-test-root-name]')?.textContent?.trim() === rootName)
    return row?.querySelector('[data-test-time-bar]')?.getAttribute('aria-label') ?? ''
  }

  /** Each facet value: `<group> <value> <count>`, and ` checked` when it is checked. */
  async facets(): Promise<string[]> {
    await settled()
    return [...document.querySelectorAll<HTMLElement>('[data-test-facet]')].map(f => {
      const box = f.querySelector<HTMLInputElement>('input[type=checkbox]')
      return `${f.dataset['group']} ${squash(f.textContent ?? '')}${box?.checked ? ' checked' : ''}`
    })
  }

  async checkFacet(group: string, value: string): Promise<void> {
    await settled()
    const facet = [...document.querySelectorAll<HTMLElement>('[data-test-facet]')].find(
      f => f.dataset['group'] === group && f.dataset['value'] === value,
    )
    const box = facet?.querySelector('input[type=checkbox]')
    if (!box) throw new Error(`No facet ${group} ${value}`)
    await click(box)
  }

  /** The summary of the histogram: the trace count and p50, p95 and p99. */
  async histogram(): Promise<string> {
    // No `settled()`: a Jig play waits for itself in `settled()`.
    return squash(document.querySelector('[data-test-histogram-summary]')?.textContent ?? '')
  }

  /** A drag on the histogram from one fraction of its width to another (0 to 1). */
  async drag(from: number, to: number): Promise<void> {
    await settled()
    const plot = document.querySelector<HTMLElement>('[data-test-histogram-plot]')
    if (!plot) throw new Error('No histogram')
    const box = plot.getBoundingClientRect()
    const x = (f: number) => box.left + f * box.width
    const y = box.top + box.height / 2
    await triggerEvent(plot, 'pointerdown', { clientX: x(from), clientY: y, button: 0 })
    await triggerEvent(plot, 'pointermove', { clientX: x(to), clientY: y })
    await triggerEvent(plot, 'pointerup', { clientX: x(to), clientY: y })
  }

  async searchText(): Promise<string> {
    await settled()
    return document.querySelector<HTMLInputElement>('[data-test-fw-field="q"] input')?.value ?? ''
  }

  /** Types the text in the search field, and sends the search. */
  async search(text: string): Promise<void> {
    await fillIn('[data-test-fw-field="q"] input', text)
    await this.elementBy(role('button', { name: 'Search' })).click()
  }

  async fieldErrors(): Promise<string[]> {
    return (await this.elementBy(testId('fw-error')).texts()).map(squash)
  }

  /** The pressed range button. */
  async range(): Promise<string> {
    await settled()
    return squash(
      document.querySelector('[data-test-trace-range] [aria-pressed="true"]')?.textContent ?? '',
    )
  }

  async setRange(label: string): Promise<void> {
    await this.elementBy(role('button', { name: label })).click()
  }

  /** Follows "Related traces" of the span panel of the trace page. */
  async followRelated(): Promise<void> {
    await this.elementBy(role('link', { name: 'Related traces' })).click()
  }
}
host(role('main'))(TracesListHarness)
