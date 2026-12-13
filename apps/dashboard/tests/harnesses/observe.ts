import {
  ComponentHarness,
  Harness,
  configure,
  frame,
  label,
  role,
  testId,
  text,
} from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'
import { GridHarness } from '@ember-lattice/test-support'
import { click, currentURL, settled, visit, waitUntil } from '@ember/test-helpers'
import { ListInspectorHarness } from './inspector.ts'

// The dashboard uses `data-test-*` attributes, as Formwright does (`data-test-fw-error`).
configure({ testIdAttribute: 'data-test-*' })

const squash = (text: string) => text.replace(/\s+/g, ' ').trim()

type HarnessClass = abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown
const host = (selector: Selector) => (Class: HarnessClass) =>
  Harness({ host: selector })(Class, undefined as never)

/** One redaction rule as the rows give it. */
export interface RuleRowValues {
  id?: string
  kind?: 'keys' | 'detect' | 'pattern'
  value?: string
  action?: 'drop' | 'mask' | 'hash'
}

/** `<RedactRulesControl>`: a group named "Redaction rules", with one list item for each rule. */
export class RedactRulesHarness extends ComponentHarness {
  private row(n: number) {
    return {
      id: this.elementBy(label(`Id of rule ${n}`)),
      kind: this.elementBy(label(`Matcher of rule ${n}`)),
      value: this.elementBy(label(`Value of rule ${n}`)),
      action: this.elementBy(label(`Action of rule ${n}`)),
    }
  }

  /** Each rule as `<id> <matcher> <value> <action>`. */
  async rules(): Promise<string[]> {
    const count = await this.elementBy(role('listitem')).count()
    const rules: string[] = []
    for (let n = 1; n <= count; n++) {
      const row = this.row(n)
      const [id, kind, value, action] = await Promise.all([
        row.id.inputValue(),
        row.kind.inputValue(),
        row.value.inputValue(),
        row.action.inputValue(),
      ])
      rules.push(`${id} ${kind} ${value} ${action}`)
    }
    return rules
  }

  /** Adds a rule at the end. */
  async add(): Promise<void> {
    await this.elementBy(role('button', { name: 'Add a rule' })).click()
  }

  /** Sets the fields of rule `n` (from 1). */
  async set(n: number, values: RuleRowValues): Promise<void> {
    const row = this.row(n)
    if (values.id !== undefined) await row.id.fill(values.id)
    if (values.kind !== undefined) await row.kind.selectOption(values.kind)
    if (values.value !== undefined) await row.value.fill(values.value)
    if (values.action !== undefined) await row.action.selectOption(values.action)
  }

  async remove(n: number): Promise<void> {
    await this.elementBy(role('button', { name: `Remove rule ${n}` })).click()
  }
}
host(role('group', { name: 'Redaction rules' }))(RedactRulesHarness)

/**
 * The redaction rules of the Privacy page: a list of read-only rows, and the fields of the
 * selected rule in the inspector (the console workspace PRD, WI-6). It has the API of
 * `RedactRulesHarness`. `set` and `remove` select the rule first.
 */
export class PrivacyRulesHarness extends ComponentHarness {
  /** Each rule as `<id> <matcher> <value> <action>`. */
  async rules(): Promise<string[]> {
    return (await this.elementBy(testId('redact-rule')).texts()).map(t =>
      squash(t).replace(/^\d+ /, ''),
    )
  }

  async add(): Promise<void> {
    await this.elementBy(role('button', { name: 'Add a rule' })).click()
  }

  private async select(n: number): Promise<void> {
    await click(`[data-test-redact-rule="${n}"] a`)
  }

  /** Selects rule `n` (from 1) and sets its fields in the inspector. */
  async set(n: number, values: RuleRowValues): Promise<void> {
    await this.select(n)
    if (values.id !== undefined) await this.elementBy(label(`Id of rule ${n}`)).fill(values.id)
    if (values.kind !== undefined)
      await this.elementBy(label(`Matcher of rule ${n}`)).selectOption(values.kind)
    if (values.value !== undefined)
      await this.elementBy(label(`Value of rule ${n}`)).fill(values.value)
    if (values.action !== undefined)
      await this.elementBy(label(`Action of rule ${n}`)).selectOption(values.action)
  }

  async remove(n: number): Promise<void> {
    await this.select(n)
    await this.elementBy(role('button', { name: `Remove rule ${n}` })).click()
  }
}
host(testId('privacy'))(PrivacyRulesHarness)

/**
 * A Lattice grid of the dashboard (`<DataGrid>`). It reads through `GridHarness` of
 * `@ember-lattice/test-support`, so a test reads the grid as a user does: by the ARIA roles.
 */
export class DataGridHarness extends GridHarness {
  /**
   * The text of each data row, with the cells joined by a space and no empty cells. The grid
   * puts only the rows in view in the DOM, so this scrolls to each row that is not there.
   */
  async rowTexts(): Promise<string[]> {
    const ids = await this.columnIds()
    const count = await this.rowCount()
    const header = await this.headerRowCount()
    const texts: string[] = []
    for (let row = 0; row < count; row++) {
      if (!(await this.renderedRowIndexes()).includes(row + header + 1)) await this.scrollToRow(row)
      const cells = await Promise.all(ids.map(id => this.cell(row, id).text()))
      texts.push(squash(cells.join(' ')))
    }
    return texts
  }

  /** The text of each cell of one column, from the first row to the last. */
  async column(id: string): Promise<string[]> {
    const count = await this.rowCount()
    const header = await this.headerRowCount()
    const texts: string[] = []
    for (let row = 0; row < count; row++) {
      if (!(await this.renderedRowIndexes()).includes(row + header + 1)) await this.scrollToRow(row)
      texts.push(squash(await this.cell(row, id).text()))
    }
    return texts
  }

  /** Clicks a column header: the first click sorts it, the next click turns the order. */
  async sortBy(header: string): Promise<void> {
    await this.header(header).toggleSort()
  }

  /** The number of data rows in the DOM. The grid renders only the rows in view. */
  async renderedRowCount(): Promise<number> {
    return (await this.renderedRowIndexes()).length
  }
}

/** A harness of a part that has one or more `<DataGrid>`s. */
abstract class GridHostHarness extends ComponentHarness {
  /** The grid with this accessible name, in this part. */
  grid(name: string): DataGridHarness {
    return DataGridHarness.named(this._env, name, this._scope)
  }

  /** The grid with rows under rows (`role="treegrid"`) with this accessible name. */
  tree(name: string): DataGridHarness {
    return DataGridHarness.named(this._env, name, this._scope, 'treegrid')
  }

  /** The text of each row of a grid, or `[]` when the part has no grid with the name. */
  protected async gridRows(name: string): Promise<string[]> {
    if ((await this.elementBy(role('grid', { name })).count()) === 0) return []
    return this.grid(name).rowTexts()
  }
}

/** `<EventsSummary>`: a region named "Event summary", with a table of events and of rejects. */
export class EventsSummaryHarness extends GridHostHarness {
  /** Each event as `<name> <count> <users> <schema>`, with no users with no Users column. No grid (the empty state) gives `[]`. */
  async events(): Promise<string[]> {
    return this.gridRows('Events')
  }

  /** The accessible name of each 7-day sparkline, in row order. */
  async sparklines(): Promise<string[]> {
    return this.elementBy(testId('sparkline')).map(
      async s => (await s.attribute('aria-label')) ?? '',
    )
  }

  /** Each rejected event as `<name> <reason> <count>`. */
  async rejects(): Promise<string[]> {
    return this.gridRows('Rejected events')
  }

  /** The text of each Users cell, in row order. `[]` when the grid has no Users column. */
  async users(): Promise<string[]> {
    if ((await this.elementBy(role('grid', { name: 'Events' })).count()) === 0) return []
    const grid = this.grid('Events')
    return (await grid.columnIds()).includes('users') ? grid.column('users') : []
  }

  /** The title of each Users cell with no count (—), in row order. */
  async unknownUsers(): Promise<string[]> {
    return this.elementBy(testId('event-users-unknown')).map(
      async s => (await s.attribute('title')) ?? '',
    )
  }

  /** Clicks the event `name`: it shows in the inspector (the console workspace PRD, FR-1). */
  async select(name: string): Promise<void> {
    await this.elementBy(role('link', { name })).click()
  }
}
host(role('region', { name: 'Event summary' }))(EventsSummaryHarness)

/** `<ExperimentList>`: a region named "Experiments", with a table of experiments. */
export class ExperimentListHarness extends GridHostHarness {
  /** Each experiment as `<key> <flag> <primary metric> <lift so far> <status>`. */
  async rows(): Promise<string[]> {
    return this.grid('Experiments').rowTexts()
  }

  /** Clicks the experiment `key`: it shows in the inspector (the console workspace PRD, FR-1). */
  async select(key: string): Promise<void> {
    await this.elementBy(role('link', { name: key })).click()
  }
}
host(role('region', { name: 'Experiments' }))(ExperimentListHarness)

/** `<GuardHealth>`: the guards of the rollouts and their state (Kiln Tracker WI-17). */
export class GuardHealthHarness extends GridHostHarness {
  /** Each guard as `<id> <flag> <metric> <state> <variations> <control> <action>`. */
  async guards(): Promise<string[]> {
    return this.gridRows('Guards')
  }
}
host(role('region', { name: 'Guard health' }))(GuardHealthHarness)

/** A form in a region of its own: the Releases page has two forms with the same labels. */
abstract class RegionFormHarness extends ComponentHarness {
  protected abstract readonly button: string

  async fill(fieldLabel: string, value: string): Promise<void> {
    await this.elementBy(label(fieldLabel)).fill(value)
  }

  async submit(): Promise<void> {
    await this.elementBy(role('button', { name: this.button })).click()
  }
}

/** The form that sets the code links of a service in a release (the Releases page, FR-11). */
export class ReleaseCodeFormHarness extends RegionFormHarness {
  protected readonly button = 'Save the code links'
}
host(role('region', { name: 'Set the code links' }))(ReleaseCodeFormHarness)

/** The form that uploads a source map (the Releases page). */
export class SourceMapFormHarness extends RegionFormHarness {
  protected readonly button = 'Upload the source map'

  /** The form is in the inspector (console WI-4): "Upload a source map" opens it first. */
  async fill(fieldLabel: string, value: string): Promise<void> {
    if (!document.querySelector('[data-test-source-map-form]')) {
      await click('[data-test-upload-source-map]')
    }
    await super.fill(fieldLabel, value)
  }
}
host(role('region', { name: 'Upload a source map' }))(SourceMapFormHarness)

/** `<ReleaseCode>`: the code links of the releases, and the form that sets them (FR-11). */
export class ReleaseCodeHarness extends GridHostHarness {
  /** Each code link row as `<release> <service> <repository> <commit> <path maps>`. */
  async rows(): Promise<string[]> {
    return this.gridRows('Code links')
  }

  form(): ReleaseCodeFormHarness {
    return this.childHarness(ReleaseCodeFormHarness)
  }

  /** The error messages of the form fields. */
  async fieldErrors(): Promise<string[]> {
    return this.elementBy(testId('fw-error')).texts()
  }
}
host(role('region', { name: 'Code links' }))(ReleaseCodeHarness)

/** The page that the app shows: the `main` element. */
export class DashboardPageHarness extends GridHostHarness {
  async heading(): Promise<string> {
    return this.elementBy(role('heading', { level: 1 })).text()
  }

  /** The error messages of the form fields. */
  async fieldErrors(): Promise<string[]> {
    return this.elementBy(testId('fw-error')).texts()
  }

  /** The text of the error alert of a failed request, or `''`. */
  async requestError(): Promise<string> {
    const alert = this.elementBy(testId('error'))
    return (await alert.count()) ? (await alert.text()).trim() : ''
  }

  async fill(fieldLabel: string, value: string): Promise<void> {
    const field = this.elementBy(label(fieldLabel))
    // A form in the inspector can have a field with the name of a grid of the list ("Channels").
    const box =
      (await field.count()) > 1 ? this.elementBy(role('textbox', { name: fieldLabel })) : field
    await box.fill(value)
  }

  async select(fieldLabel: string, value: string): Promise<void> {
    await this.elementBy(label(fieldLabel)).selectOption(value)
  }

  /** The value of the field with this label. */
  async valueOf(fieldLabel: string): Promise<string> {
    return this.elementBy(label(fieldLabel)).inputValue()
  }

  /** The text of an element with a `data-test-<id>` attribute, or `''`. */
  async textOf(id: string): Promise<string> {
    const element = this.elementBy(testId(id))
    return (await element.count()) ? (await element.text()).trim() : ''
  }

  async submit(name: string): Promise<void> {
    await this.elementBy(role('button', { name })).click()
  }

  async hasText(value: string): Promise<boolean> {
    return (await this.elementBy(testId(value)).count()) > 0
  }

  /** The redaction rules of the Privacy page. */
  rules(): PrivacyRulesHarness {
    return this.childHarness(PrivacyRulesHarness)
  }

  /** The form "Upload a source map" of the Releases page. */
  sourceMapForm(): SourceMapFormHarness {
    return this.childHarness(SourceMapFormHarness)
  }

  /** The form "Set the code links" of the Releases page. */
  releaseCodeForm(): ReleaseCodeFormHarness {
    return this.childHarness(ReleaseCodeFormHarness)
  }

  events(): EventsSummaryHarness {
    return this.childHarness(EventsSummaryHarness)
  }

  metrics(): MetricRowsHarness {
    return this.childHarness(MetricRowsHarness)
  }

  results(): ExperimentResultsHarness {
    return this.childHarness(ExperimentResultsHarness)
  }

  experiments(): ExperimentListHarness {
    return this.childHarness(ExperimentListHarness)
  }

  waterfall(): TraceWaterfallHarness {
    return this.childHarness(TraceWaterfallHarness)
  }

  conditions(): AlertConditionsHarness {
    return this.childHarness(AlertConditionsHarness)
  }

  /** The facts of a replay ("About this replay"), one for each item. */
  async replayFacts(): Promise<string[]> {
    return this.childHarness(ReplayFactsHarness).items()
  }

  /** The URL of the app now (the route and its query params). */
  async url(): Promise<string> {
    await settled()
    return currentURL()
  }

  /**
   * Opens a replay `runs` times, and gives the 95th percentile of the time to the first frame
   * (the play button is on when rrweb has built it), in ms (NFR-1).
   */
  async firstFrameP95(url: string, runs: number): Promise<number> {
    const times: number[] = []
    for (let run = 0; run < runs; run++) {
      // Another page between the runs, so each run builds the player again.
      await visit('/replays')
      const t0 = performance.now()
      await visit(url)
      await this.player().ready()
      times.push(performance.now() - t0)
    }
    times.sort((a, b) => a - b)
    return times[Math.ceil(0.95 * times.length) - 1]!
  }

  capture(): CaptureRulesHarness {
    return this.childHarness(CaptureRulesHarness)
  }

  inspector(): ReplayInspectorHarness {
    return this.childHarness(ReplayInspectorHarness)
  }

  player(): ReplayPlayerHarness {
    return this.childHarness(ReplayPlayerHarness)
  }

  aiUsage(): AiUsageHarness {
    return this.childHarness(AiUsageHarness)
  }

  issues(): IssueListHarness {
    return this.childHarness(IssueListHarness)
  }

  /** The error event of the issue page (the page has one in these tests). */
  issueEvent(): IssueEventHarness {
    return this.childHarness(IssueEventHarness)
  }

  /** The text of each cell of the column `id` of a grid. `[]` when the grid has no such column. */
  async columnOf(name: string, id: string): Promise<string[]> {
    if ((await this.elementBy(role('grid', { name })).count()) === 0) return []
    const grid = this.grid(name)
    return (await grid.columnIds()).includes(id) ? grid.column(id) : []
  }

  /** The `title` of each element with the test id, in document order. */
  async titlesOf(id: string): Promise<string[]> {
    return this.elementBy(testId(id)).map(async e => (await e.attribute('title')) ?? '')
  }

  /** The `aria-label` of each element with the test id, in document order. */
  async labelsOf(id: string): Promise<string[]> {
    return this.elementBy(testId(id)).map(async e => (await e.attribute('aria-label')) ?? '')
  }

  /** Each row of a grid with an accessible name, with ISO times as `<time>`. */
  async tableRows(name: string): Promise<string[]> {
    const tree = (await this.elementBy(role('treegrid', { name })).count()) > 0
    const grid = tree ? this.tree(name) : this.grid(name)
    return (await grid.rowTexts()).map(row =>
      row.replace(/\d{4}-\d{2}-\d{2}[T ][0-9:.]+Z?/g, '<time>'),
    )
  }

  /**
   * Clicks a link. A link in a list selects its row (the console workspace PRD, FR-1): then this
   * opens the full page from the inspector, as the link did before.
   */
  async follow(linkText: string | RegExp): Promise<void> {
    await this.elementBy(role('link', { name: linkText })).click()
    if (!/[?&]sel=/.test(currentURL())) return
    const open = [...document.querySelectorAll<HTMLElement>('[data-jn-inspector-pane] a')].find(a =>
      /^(Open the .+ page|Open as page ↵)$/.test(squash(a.textContent ?? '')),
    )
    if (open) await click(open)
  }

  async check(fieldLabel: string, on: boolean): Promise<void> {
    const box = this.elementBy(label(fieldLabel))
    if (on) await box.check()
    else await box.uncheck()
  }
}
host(role('main'))(DashboardPageHarness)

/** One metric as the rows give it. */
export interface MetricRowValues {
  id?: string
  event?: string
  aggregate?: 'count' | 'sum' | 'conversion'
  property?: string
  windowDays?: string
  direction?: 'increase' | 'decrease'
}

/** `<MetricRowsControl>`: a group named "Metrics", with one list item for each metric. */
export class MetricRowsHarness extends ComponentHarness {
  /** Each metric as `<role> <id> <event> <aggregate> <window> <direction>`. */
  async metrics(): Promise<string[]> {
    const count = await this.elementBy(role('listitem')).count()
    const rows: string[] = []
    for (let n = 1; n <= count; n++) {
      const values = await Promise.all(
        ['Id', 'Event', 'Aggregate', 'Direction'].map(f =>
          this.elementBy(label(`${f} of metric ${n}`)).inputValue(),
        ),
      )
      const days = await this.elementBy(label(`Window of metric ${n} in days`)).inputValue()
      rows.push(
        `${n === 1 ? 'primary' : 'guardrail'} ${values[0]} ${values[1]} ${values[2]} ${days} ${values[3]}`,
      )
    }
    return rows
  }

  async addGuardrail(): Promise<void> {
    await this.elementBy(role('button', { name: 'Add a guardrail' })).click()
  }

  /** Sets the fields of metric `n` (from 1). */
  async set(n: number, values: MetricRowValues): Promise<void> {
    const field = (name: string) => this.elementBy(label(`${name} of metric ${n}`))
    if (values.id !== undefined) await field('Id').fill(values.id)
    if (values.event !== undefined) await field('Event').fill(values.event)
    if (values.aggregate !== undefined) await field('Aggregate').selectOption(values.aggregate)
    if (values.property !== undefined) await field('Property').fill(values.property)
    if (values.windowDays !== undefined) {
      await this.elementBy(label(`Window of metric ${n} in days`)).fill(values.windowDays)
    }
    if (values.direction !== undefined) await field('Direction').selectOption(values.direction)
  }

  async remove(n: number): Promise<void> {
    await this.elementBy(role('button', { name: `Remove metric ${n}` })).click()
  }
}
host(role('group', { name: 'Metrics' }))(MetricRowsHarness)

/** `<ExperimentResults>`: a region named "Experiment results". */
export class ExperimentResultsHarness extends GridHostHarness {
  /** Each row: the cells joined by a space, with no empty cells. */
  async rows(): Promise<string[]> {
    return this.grid('Metrics').rowTexts()
  }

  async units(): Promise<string> {
    return (await this.elementBy(text(/^Units:/)).text()).trim()
  }

  async hasMismatch(): Promise<boolean> {
    return (await this.elementBy(text('Sample ratio mismatch')).count()) > 0
  }
}
host(role('region', { name: 'Experiment results' }))(ExperimentResultsHarness)

/** `<ExperimentSummary>`: a region named "Experiment summary", with the cards and the effect rows. */
export class ExperimentSummaryHarness extends ComponentHarness {
  /** The text of the card `id` (`exposures` or `sample-ratio`), such as `Exposures 2380`. */
  async card(id: 'exposures' | 'sample-ratio'): Promise<string> {
    return squash(await this.elementBy(testId(id)).text())
  }

  /** The heading of the effect rows, with the interval level. */
  async heading(): Promise<string> {
    return squash(await this.elementBy(role('heading', { level: 3 })).text())
  }

  /** Each effect row: `<metric> <role> <effect> [OK|Harmful]`. */
  async lifts(): Promise<string[]> {
    return this.elementBy(role('listitem')).map(async i => squash(await i.text()))
  }
}
host(role('region', { name: 'Experiment summary' }))(ExperimentSummaryHarness)

/** `<IssueList>`: a region named "Issues", with a table of issues. */
export class IssueListHarness extends GridHostHarness {
  /**
   * Each issue row as its text, with the age of the last event (`2 min`) as `<time>`. The users
   * cell is in it; the 24 h sparkline has no text.
   */
  async rows(): Promise<string[]> {
    return (await this.grid('Issues').rowTexts()).map(row =>
      row.replace(/\b(now|\d+ (min|h|d|w))\b/, '<time>'),
    )
  }

  /** Clicks the issue with the error type `type`: it shows in the inspector (FR-1 of the console PRD). */
  async select(type: string): Promise<void> {
    await this.elementBy(role('link', { name: new RegExp(`^${type} `) })).click()
  }

  /** Selects the issue, then opens its full page from the inspector. */
  async open(type: string): Promise<void> {
    await this.select(type)
    await new ListInspectorHarness(this._env).clickInPane('Open the issue page')
  }
}
host(role('region', { name: 'Issues' }))(IssueListHarness)

/** `<IssueEventView>`: an article named "Error event". */
export class IssueEventHarness extends GridHostHarness {
  /** The lines of the stack text: the "Raw" mode of the stack view (FR-16). */
  async stack(): Promise<string[]> {
    await this.section('Stack')
    if (!document.querySelector('[data-test-stack-raw]')) {
      const raw = [
        ...document.querySelectorAll<HTMLElement>('[data-test-stack-modes] button'),
      ].find(b => b.textContent?.trim() === 'Raw')
      raw?.click()
      // No `settled()`: in a Jig play it waits for the play itself.
      await waitUntil(() => document.querySelector('[data-test-stack-raw]'))
    }
    return (document.querySelector('[data-test-stack-raw]')?.textContent ?? '').split('\n')
  }

  /**
   * Opens the tab of a section of the event, on the issue page (console WI-11). In a Jig story
   * the event has no tabs, and all the sections show.
   */
  private async section(name: string): Promise<void> {
    const tab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      t => t.textContent?.trim() === name,
    )
    if (!tab || tab.getAttribute('aria-selected') === 'true') return
    // The harness click: the tabs select on the pointer events, which `tab.click()` does not send.
    await new ListInspectorHarness(this._env).selectTab(name)
  }

  async breadcrumbs(): Promise<string[]> {
    await this.section('Breadcrumbs')
    const items = this.elementBy(role('listitem'))
    return (await items.count()) ? items.texts() : []
  }

  /** Each span of the trace as its row text. */
  async spans(): Promise<string[]> {
    await this.section('Trace')
    return this.gridRows('Trace')
  }

  /** Each log of the trace as its row text, with no time. */
  async logs(): Promise<string[]> {
    await this.section('Trace')
    return (await this.gridRows('Logs')).map(r => r.replace(/^\d{2}:\d{2}:\d{2}\.\d{3} /, ''))
  }

  async hasNoTrace(): Promise<boolean> {
    await this.section('Trace')
    return (await this.elementBy(testId('no-trace')).count()) > 0
  }
}
host(role('article', { name: 'Error event' }))(IssueEventHarness)

/** `<TraceWaterfall>`: a region named "Trace waterfall", with one list item for each span. */
export class TraceWaterfallHarness extends ComponentHarness {
  /**
   * The trace page opens the waterfall first (DEC-1 of the code links PRD). When the page shows
   * another view, this switches it to the waterfall, as a user does.
   */
  async #show(): Promise<void> {
    // No `settled()` first: in a Jig play it waits for the play itself.
    if (document.querySelector('.bd-waterfall')) return
    const button = document.querySelector<HTMLElement>(
      '[data-test-trace-views] [data-test-option="waterfall"]',
    )
    if (button) {
      button.click()
      await settled()
    }
  }

  /**
   * Each span as `<depth dots><name> <service> <duration>` and, for an AI span, the model,
   * the tokens and the cost.
   */
  async rows(): Promise<string[]> {
    await this.#show()
    const rows: string[] = []
    for (const item of await this.elementBy(role('listitem')).all()) {
      const depth = Number(await item.attribute('data-depth'))
      rows.push(`${'.'.repeat(depth)}${squash(await item.text())}`)
    }
    return rows
  }

  /** The name of the selected span, or `''`. */
  async selected(): Promise<string> {
    await this.#show()
    await settled()
    const row = document.querySelector('.bd-waterfall-row[data-selected] .bd-waterfall-pick')
    return squash(row?.textContent ?? '')
  }

  /** `true` when the selected span is in the view of the window. */
  async selectedInView(): Promise<boolean> {
    await this.#show()
    await settled()
    const row = document.querySelector('.bd-waterfall-row[data-selected]')
    if (!row) return false
    const box = row.getBoundingClientRect()
    return box.bottom > 0 && box.top < window.innerHeight
  }

  /** The name of the span at the playhead of the replay (FR-18), or `''`. */
  async atPlayhead(): Promise<string> {
    await this.#show()
    const row = document.querySelector(
      '.bd-waterfall-row[data-current] .bd-waterfall-name > .bd-mono',
    )
    return squash(row?.textContent ?? '')
  }

  /** Clicks the name of a span. */
  async pick(name: string): Promise<void> {
    await this.#show()
    await this.elementBy(role('button', { name })).click()
  }

  /** Clicks "Watch at this span" of a span. */
  async watchAtSpan(name: string): Promise<void> {
    await this.#show()
    await this.elementBy(role('link', { name: `Watch at this span: ${name}` })).click()
  }
}
host(role('region', { name: 'Trace waterfall' }))(TraceWaterfallHarness)

/** `<AiUsage>`: a region named "AI models", with a table of models. */
export class AiUsageHarness extends GridHostHarness {
  async rows(): Promise<string[]> {
    return this.grid('AI models').rowTexts()
  }
}
host(role('region', { name: 'AI models' }))(AiUsageHarness)

/** The facts of the replay page: a list named "About this replay". */
export class ReplayFactsHarness extends ComponentHarness {
  async items(): Promise<string[]> {
    return this.elementBy(role('listitem')).map(async i => squash(await i.text()))
  }
}
host(role('list', { name: 'About this replay' }))(ReplayFactsHarness)

/** The capture rules fields of the Privacy page (FR-15). */
export class CaptureRulesHarness extends ComponentHarness {
  /** The console levels that are on. */
  async levels(): Promise<string[]> {
    const levels = ['debug', 'log', 'info', 'warn', 'error']
    const on: string[] = []
    for (const level of levels) {
      const box = this.elementBy(role('checkbox', { name: `Record console.${level}` }))
      if ((await box.attribute('aria-checked')) === 'true' || (await box.isChecked()))
        on.push(level)
    }
    return on
  }

  async setLevel(level: string, on: boolean): Promise<void> {
    const box = this.elementBy(role('checkbox', { name: `Record console.${level}` }))
    const now = (await box.attribute('aria-checked')) === 'true'
    if (now !== on) await box.click()
  }

  /** Adds a URL pattern to the network allow list. */
  async addUrl(value: string): Promise<void> {
    await this.addRow('URL', value)
  }

  /** Adds a header name to the header list. */
  async addHeader(value: string): Promise<void> {
    await this.addRow('header', value)
  }

  async setBodies(on: boolean): Promise<void> {
    const control = this.elementBy(role('switch', { name: 'Record bodies' }))
    if ((await control.isChecked()) !== on) await control.click()
  }

  private async addRow(noun: string, value: string): Promise<void> {
    await this.elementBy(role('button', { name: `Add a ${noun}` })).click()
    const fields = this.elementBy(role('textbox', { name: new RegExp(`^${noun} \\d+$`) }))
    const n = await fields.count()
    await this.elementBy(role('textbox', { name: `${noun} ${n}` })).fill(value)
  }
}
host(role('group', { name: 'Capture rules' }))(CaptureRulesHarness)

/** `<ReplayPlayer>`: a region named "Replay player" (FR-1 to FR-4). */
export class ReplayPlayerHarness extends ComponentHarness {
  private play = this.elementBy(testId('play'))
  private thumb = this.elementBy(role('slider', { name: 'Seek' }))

  /** The play button is on when the replay is loaded. */
  async ready(): Promise<boolean> {
    return this.play.isEnabled()
  }

  async toggle(): Promise<void> {
    await this.play.click()
  }

  /** `Play` or `Pause`. */
  async button(): Promise<string> {
    return (await this.play.text()).trim()
  }

  /** `mm:ss.s / mm:ss.s`. */
  async time(): Promise<string> {
    return (await this.elementBy(testId('replay-time')).text()).trim()
  }

  /** The URL bar: the URL at the playhead. */
  async url(): Promise<string> {
    return (await this.elementBy(testId('replay-url')).text()).trim()
  }

  /** `<width> × <height> · <scale>%`. */
  async scale(): Promise<string> {
    return (await this.elementBy(testId('replay-scale')).text()).trim()
  }

  /** The scale of the stage in percent. */
  async scalePercent(): Promise<number> {
    return Number(/(\d+)%$/.exec(await this.scale())?.[1] ?? 0)
  }

  /**
   * The cursor of the user on the stage (FR-4): `styled` when rrweb drew it and the cursor style
   * of `@rrweb/replay` applies, `unstyled` when it has no style, and `none` when there is none.
   */
  async cursor(): Promise<string> {
    const mouse = document.querySelector<HTMLElement>('[data-test-replay-stage] .replayer-mouse')
    if (!mouse) return 'none'
    const style = getComputedStyle(mouse)
    return style.position === 'absolute' && style.backgroundImage.includes('svg')
      ? 'styled'
      : 'unstyled'
  }

  /** Where the cursor is, in pixels of the recorded page. */
  async cursorAt(): Promise<{ x: number; y: number }> {
    await settled()
    const mouse = document.querySelector<HTMLElement>('[data-test-replay-stage] .replayer-mouse')
    return { x: parseFloat(mouse?.style.left ?? ''), y: parseFloat(mouse?.style.top ?? '') }
  }

  /** The animation of the click ripple: the one that the cursor gets at a click (`active`). */
  async rippleAnimation(): Promise<string> {
    const mouse = document.querySelector<HTMLElement>('[data-test-replay-stage] .replayer-mouse')
    if (!mouse) return ''
    const had = mouse.classList.contains('active')
    mouse.classList.add('active')
    const name = getComputedStyle(mouse, '::after').animationName
    if (!had) mouse.classList.remove('active')
    return name
  }

  /** `true` when "Mouse trail" is on. */
  async mouseTrail(): Promise<boolean> {
    return this.elementBy(role('switch', { name: 'Mouse trail' })).isChecked()
  }

  async toggleMouseTrail(): Promise<void> {
    await this.elementBy(role('switch', { name: 'Mouse trail' })).click()
  }

  /** `true` when the stage draws the trail of the mouse (the canvas of rrweb). */
  async trailShown(): Promise<boolean> {
    await settled()
    const tail = document.querySelector<HTMLElement>(
      '[data-test-replay-stage] .replayer-mouse-tail',
    )
    return tail !== null && getComputedStyle(tail).display !== 'none'
  }

  /** The message on the stage, or `''`. */
  async stageMessage(): Promise<string> {
    const message = this.elementBy(testId('stage-message'))
    return (await message.count()) ? (await message.text()).trim() : ''
  }

  /** The text of the seek slider for a screen reader. */
  async sliderText(): Promise<string> {
    return (await this.thumb.attribute('aria-valuetext')) ?? ''
  }

  /** Presses a key with the focus on the timeline (FR-4). */
  async pressOnTimeline(key: string): Promise<void> {
    await this.thumb.focus()
    await this.thumb.press(key)
  }

  /** Clicks the timeline at a share (0 to 1) of its width. */
  async clickTimelineAt(share: number): Promise<void> {
    const track = document.querySelector<HTMLElement>('[data-test-timeline-track]')!
    const box = track.getBoundingClientRect()
    const init: PointerEventInit = {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      button: 0,
      clientX: box.left + box.width * share,
      clientY: box.top + box.height / 2,
    }
    track.dispatchEvent(new PointerEvent('pointerdown', { ...init, buttons: 1 }))
    await this.thumb.waitFor('visible')
  }

  /** The ms that a click of the timeline at a share of its width takes to show the frame. */
  async seekMs(share: number): Promise<number> {
    const t0 = performance.now()
    await this.clickTimelineAt(share)
    await settled()
    return performance.now() - t0
  }

  /** The name of each marker of a kind (or of all kinds): `mm:ss.s · <summary>`. */
  async markers(kind?: string): Promise<string[]> {
    const marks = await this.elementBy(testId('marker')).map(async m => ({
      kind: await m.attribute('data-kind'),
      label: (await m.attribute('aria-label')) ?? '',
    }))
    return marks.filter(m => !kind || m.kind === kind).map(m => m.label)
  }

  /** Hovers the first marker of a kind: the text of its tooltip. */
  async hoverMarker(kind: string): Promise<string> {
    const marks = this.elementBy(testId('marker'))
    const kinds = await marks.map(async m => m.attribute('data-kind'))
    await marks.nth(kinds.indexOf(kind)).hover()
    return (await this.elementBy(testId('marker-tip')).text()).trim()
  }

  /** The title of each shaded part of the timeline. */
  async shades(): Promise<string[]> {
    return this.elementBy(testId('shade')).map(async s => (await s.attribute('title')) ?? '')
  }

  /** The note at the end of the timeline, or `''`. */
  async endNote(): Promise<string> {
    const note = this.elementBy(testId('timeline-end'))
    return (await note.count()) ? (await note.text()).trim() : ''
  }

  async setSpeed(label: string): Promise<void> {
    await this.elementBy(role('button', { name: label })).click()
  }

  /** The pressed speed, for example `1×`. */
  async speed(): Promise<string> {
    for (const name of ['0.5×', '1×', '2×', '4×', '8×']) {
      const option = this.elementBy(role('button', { name, exact: true }))
      if ((await option.attribute('aria-pressed')) === 'true') return name
    }
    return ''
  }

  async skipInactivity(): Promise<boolean> {
    return this.elementBy(role('switch', { name: 'Skip inactivity' })).isChecked()
  }

  async nextSignal(): Promise<void> {
    await this.elementBy(testId('next-signal')).click()
  }

  /** Opens the help dialog of the keys: its text. Then closes it. */
  async keys(): Promise<string> {
    await this.elementBy(testId('keys')).click()
    const text = squash(await this.elementBy(testId('keys-dialog')).text())
    await this.elementBy(role('button', { name: 'Close' })).click()
    return text
  }

  /** The replayed page, in the iframe of rrweb. */
  page(): ReplayPageHarness {
    return this.childHarness(ReplayPageHarness)
  }
}
host(role('region', { name: 'Replay player' }))(ReplayPlayerHarness)

/** `<ReplayInspector>`: a region named "Inspector", with tabs and a panel (FR-6 to FR-11). */
export class ReplayInspectorHarness extends GridHostHarness {
  /** Each tab as `<name>` or `<name> <count>`. */
  async tabs(): Promise<string[]> {
    return this.elementBy(role('tab')).map(async t => squash(await t.text()))
  }

  /** The name of the open tab, with no count. */
  async openTab(): Promise<string> {
    const names = await this.elementBy(role('tab')).map(async t => ({
      text: squash(await t.text()).replace(/ \d+$/, ''),
      selected: (await t.attribute('aria-selected')) === 'true',
    }))
    return names.find(n => n.selected)?.text ?? ''
  }

  async open(name: string): Promise<void> {
    await this.elementBy(role('tab', { name: new RegExp(`^${name}`) })).click()
  }

  /** Presses a key on the open tab (the APG tabs keys). */
  async pressOnTab(key: string): Promise<void> {
    const tab = this.elementBy(role('tab', { name: new RegExp(`^${await this.openTab()}`) }))
    await tab.focus()
    await tab.press(key)
  }

  /** The name of the tab with the focus, or `''`. */
  async focusedTab(): Promise<string> {
    await settled()
    const active = document.activeElement
    return active?.getAttribute('role') === 'tab'
      ? squash(active.textContent ?? '').replace(/ \d+$/, '')
      : ''
  }

  /** The text of each row of a grid of the open panel. */
  async rows(grid: string): Promise<string[]> {
    return this.gridRows(grid)
  }

  /** The text of the row at the playhead (`data-tone="current"`) of a grid, or `''`. */
  async currentRow(grid: string): Promise<string> {
    await settled()
    const row = [
      ...document.querySelectorAll(`[role=grid][aria-label="${grid}"] [role=row][data-row-id]`),
    ].find(r => r.matches('[data-tone~="current"]'))
    return row ? squash(row.textContent ?? '') : ''
  }

  /** The text of the selected row of a grid (the `row` query param), or `''`. */
  async selectedRow(grid: string): Promise<string> {
    await settled()
    const row = [
      ...document.querySelectorAll(`[role=grid][aria-label="${grid}"] [role=row][data-row-id]`),
    ].find(r => r.matches('[data-tone="selected"]'))
    return row ? squash(row.textContent ?? '') : ''
  }

  /** The text of the rows of a grid that are grey (after the playhead) and in the DOM. */
  async futureRows(grid: string): Promise<string[]> {
    await settled()
    return [
      ...document.querySelectorAll(`[role=grid][aria-label="${grid}"] [role=row][data-row-id]`),
    ]
      .filter(r => r.matches('[data-tone~="future"]'))
      .map(r => squash(r.textContent ?? ''))
  }

  /** Clicks the row of a grid whose cell in `column` has the text. */
  async clickRow(grid: string, column: string, value: string): Promise<void> {
    const g = this.grid(grid)
    const texts = await g.column(column)
    const at = texts.indexOf(value)
    if (at < 0)
      throw new Error(`No row with "${value}" in ${column} of ${grid}: ${texts.join(', ')}`)
    await g.scrollToRow(at)
    await g.cell(at, column).click()
  }

  /** Presses a key in the cell of a row of a grid (the keys of the grid). */
  async pressInRow(grid: string, column: string, value: string, key: string): Promise<void> {
    const g = this.grid(grid)
    const at = (await g.column(column)).indexOf(value)
    await g.scrollToRow(at)
    await g.cell(at, column).press(key)
  }

  /**
   * Scrolls the rows of a grid as a user does: a wheel in the grid, then a scroll to its end, or
   * to its start when it is at its end already.
   */
  async scrollGrid(grid: string): Promise<void> {
    const scroller = document.querySelector<HTMLElement>(
      `[role=grid][aria-label="${grid}"] .lt-scroller`,
    )
    if (!scroller) throw new Error(`No grid ${grid}`)
    const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1
    scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: atEnd ? -400 : 400, bubbles: true }))
    scroller.scrollTop = atEnd ? 0 : scroller.scrollHeight
    // The scroll event comes on the next frame.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await settled()
  }

  async follow(): Promise<boolean> {
    return this.elementBy(role('switch', { name: 'Follow playback' })).isChecked()
  }

  async setFollow(): Promise<void> {
    await this.elementBy(role('switch', { name: 'Follow playback' })).click()
  }

  /** `true` when "Show trace" is on: the trace panel is beside the replay (FR-18). */
  async traceShown(): Promise<boolean> {
    return this.elementBy(role('switch', { name: 'Show trace' })).isChecked()
  }

  /** Turns "Show trace" on or off. */
  async toggleTrace(): Promise<void> {
    await this.elementBy(role('switch', { name: 'Show trace' })).click()
  }

  async search(fieldLabel: string, value: string): Promise<void> {
    await this.elementBy(label(fieldLabel)).fill(value)
  }

  /** Presses a filter chip (a button of a group of the tools). */
  async chip(name: string | RegExp): Promise<void> {
    await this.elementBy(role('button', { name })).click()
  }

  /** Opens a tab of the detail of a request. */
  async detailTab(name: string): Promise<void> {
    await this.elementBy(testId('detail-tab'))
      .nth(['Headers', 'Payload', 'Response', 'Timing', 'Trace'].indexOf(name))
      .click()
  }

  /** The text of the open detail tab of a request. */
  async detail(): Promise<string> {
    await settled()
    return squash(await this.elementBy(testId('detail')).text())
  }

  /** The names of the spans of the trace of a request, in waterfall order. */
  async traceSpans(): Promise<string[]> {
    await settled()
    return [
      ...document.querySelectorAll(
        '[aria-label="Trace of the request"] .bd-waterfall-name .bd-mono',
      ),
    ].map(n => squash(n.textContent ?? ''))
  }

  /** The text of a part of the panel with a test id, or `''`. */
  async textOf(id: string): Promise<string> {
    const part = this.elementBy(testId(id))
    return (await part.count()) ? squash(await part.text()) : ''
  }

  /** The pairs of a description list with a test id, as `<term>: <value>`. */
  async pairs(id: string): Promise<string[]> {
    await settled()
    const list = document.querySelector(`[data-test-${id}]`)
    const out: string[] = []
    for (const dt of list?.querySelectorAll('dt') ?? []) {
      out.push(
        `${squash(dt.textContent ?? '')}: ${squash(dt.nextElementSibling?.textContent ?? '')}`,
      )
    }
    return out
  }

  /** The labels of the nodes of the Elements tree, in order. */
  async treeNodes(): Promise<string[]> {
    return this.elementBy(testId('node-label')).map(async n => squash(await n.text()))
  }

  /** Clicks a node of the Elements tree by its label. */
  async selectNode(nodeLabel: string): Promise<void> {
    const labels = await this.treeNodes()
    await this.elementBy(testId('node-label')).nth(labels.indexOf(nodeLabel)).click()
  }

  /** Hovers a node of the Elements tree: the Harnessed selector of the outlined page element. */
  async hoverNode(nodeLabel: string): Promise<string> {
    const labels = await this.treeNodes()
    await this.elementBy(testId('node')).nth(labels.indexOf(nodeLabel)).hover()
    const frame = document.querySelector<HTMLIFrameElement>('[data-test-replay-frame]')
    const outlined = [...(frame?.contentDocument?.querySelectorAll<HTMLElement>('*') ?? [])].find(
      e => e.style.outline !== '',
    )
    const test = outlined && [...outlined.attributes].find(a => a.name.startsWith('data-test-'))
    return test ? `[${test.name}]` : (outlined?.tagName.toLowerCase() ?? '')
  }

  /** "Pick an element", then a click on the element of the replayed page with this selector. */
  async pick(selector: string): Promise<void> {
    await this.elementBy(testId('pick')).click()
    const frame = document.querySelector<HTMLIFrameElement>('[data-test-replay-frame]')
    const target = frame?.contentDocument?.querySelector<HTMLElement>(selector)
    if (!target) throw new Error(`No element ${selector} in the replayed page`)
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await settled()
  }

  /** The row of a grid in the DOM whose cell in `column` has the text, after a scroll to it. */
  private async rowWith(
    grid: string,
    column: string,
    value: string,
  ): Promise<HTMLElement | undefined> {
    const g = this.grid(grid)
    await g.scrollToRow((await g.column(column)).indexOf(value))
    // A narrow panel scrolls the columns across, and Lattice puts only the columns in view in
    // the DOM: scroll to the end, where the actions are.
    const scroller = document.querySelector<HTMLElement>(
      `[role=grid][aria-label="${grid}"] .lt-scroller`,
    )
    if (scroller) scroller.scrollLeft = scroller.scrollWidth
    // Lattice renders the columns in view on the next frame.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await settled()
    return [
      ...document.querySelectorAll<HTMLElement>(
        `[role=grid][aria-label="${grid}"] [role=row][data-row-id]`,
      ),
    ].find(
      r => squash(r.querySelector(`[data-column-id="${column}"]`)?.textContent ?? '') === value,
    )
  }

  /** Clicks "Open trace" of the row of a grid whose cell in `column` has the text. */
  async openTrace(grid: string, column: string, value: string): Promise<void> {
    const target = (await this.rowWith(grid, column, value))?.querySelector<HTMLElement>(
      '[data-test-open-trace]',
    )
    if (!target) throw new Error(`No "Open trace" link in the row "${value}" of ${grid}`)
    // A click of a user starts with a pointer down in the grid.
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    target.click()
    await settled()
  }

  /** Why the row of a grid has no trace (FR-8 of the code links PRD), or `''`. */
  async noTrace(grid: string, column: string, value: string): Promise<string> {
    const row = await this.rowWith(grid, column, value)
    return squash(row?.querySelector('[data-test-no-trace]')?.textContent ?? '')
  }

  /**
   * How "Open trace" of a row looks (FR-16): its color (`accent` for the token `--bd-link`, `muted`
   * for `--muted-foreground`, else the color), whether it has an underline and an icon, and its
   * tooltip.
   */
  async traceLinkLook(
    grid: string,
    column: string,
    value: string,
  ): Promise<{ color: string; underline: boolean; icon: boolean; tooltip: string }> {
    const row = await this.rowWith(grid, column, value)
    const link = row?.querySelector<HTMLElement>(
      '[data-test-open-trace], [data-test-open-trace-off]',
    )
    if (!link) throw new Error(`No "Open trace" in the row "${value}" of ${grid}`)
    const resolve = (token: string) => {
      const probe = document.createElement('span')
      probe.style.color = `var(${token})`
      link.parentElement!.append(probe)
      const color = getComputedStyle(probe).color
      probe.remove()
      return color
    }
    const style = getComputedStyle(link)
    const color =
      style.color === resolve('--bd-link')
        ? 'accent'
        : style.color === resolve('--muted-foreground')
          ? 'muted'
          : style.color
    return {
      color,
      underline: style.textDecorationLine.includes('underline'),
      icon: link.querySelector('svg') !== null,
      tooltip: link.getAttribute('title') ?? '',
    }
  }

  /** "Open trace" of a row: `link`, `off: <tooltip>`, or `none` for a row with no trace. */
  async traceAction(grid: string, column: string, value: string): Promise<string> {
    const row = await this.rowWith(grid, column, value)
    if (row?.querySelector('[data-test-open-trace]')) return 'link'
    const off = row?.querySelector('[data-test-open-trace-off]')
    return off ? `off: ${off.getAttribute('title')}` : 'none'
  }

  /**
   * `true` when the grid of the open tab fills its panel down to the bottom (FR-17), and the panel
   * itself does not scroll: only the grid scrolls.
   */
  async gridFillsPanel(grid: string): Promise<boolean> {
    await settled()
    const panel = document.querySelector<HTMLElement>('.bd-inspector-panel')
    const element = document
      .querySelector(`[role=grid][aria-label="${grid}"]`)
      ?.closest<HTMLElement>('.bd-grid')
    if (!panel || !element) return false
    const bottom = panel.getBoundingClientRect().bottom
    return (
      Math.abs(bottom - element.getBoundingClientRect().bottom) <= 2 &&
      panel.scrollHeight <= panel.clientHeight + 1
    )
  }

  /** The lines of the code of an error: `<line> <text>`, with `>` at the line of the frame. */
  async code(): Promise<string[]> {
    await settled()
    return [...document.querySelectorAll('[data-test-code] > div')].map(
      d =>
        `${d.hasAttribute('data-hit') ? '>' : ' '}${squash(d.children[0]?.textContent ?? '')} ${(d.children[1]?.textContent ?? '').trim()}`,
    )
  }
}
host(role('region', { name: 'Inspector' }))(ReplayInspectorHarness)

/** `<ReplayTracePanel>`: a region named "Trace beside the replay" (FR-18). */
export class TracePanelHarness extends ComponentHarness {
  /** The id of the trace in the panel, or `''`. */
  async traceId(): Promise<string> {
    const id = this.elementBy(testId('trace-panel-id'))
    return (await id.count()) ? (await id.text()).trim() : ''
  }

  /** The layout width of the panel in CSS pixels (the test root is scaled, the layout is not). */
  async width(): Promise<number> {
    return document.querySelector<HTMLElement>('[data-test-trace-panel]')?.offsetWidth ?? 0
  }

  /** The number of lines of the heading "Trace": 1 when it has the width of its text. */
  async headingLines(): Promise<number> {
    const heading = document.querySelector<HTMLElement>('[data-test-trace-panel] h2')
    if (!heading) throw new Error('No heading in the trace panel')
    const style = getComputedStyle(heading)
    const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
    return Math.round((heading.offsetHeight - padding) / parseFloat(style.lineHeight))
  }

  /** The note of the panel when it has no trace, or `''`. */
  async message(): Promise<string> {
    const note = this.elementBy(testId('trace-panel-message'))
    return (await note.count()) ? squash(await note.text()) : ''
  }

  waterfall(): TraceWaterfallHarness {
    return this.childHarness(TraceWaterfallHarness)
  }

  /** The pressed view of the panel: `Flame graph` or `Waterfall` (FR-9). */
  async view(): Promise<string> {
    await settled()
    return squash(
      document.querySelector(
        '[data-test-trace-panel] [data-test-trace-views] [aria-pressed="true"]',
      )?.textContent ?? '',
    )
  }

  async setView(name: string): Promise<void> {
    await this.elementBy(role('button', { name })).click()
  }

  /** The name of the span in the compact span panel, or `''`. */
  async spanTitle(): Promise<string> {
    await settled()
    return squash(
      document.querySelector('[data-test-trace-panel] .bd-span-head h2')?.textContent ?? '',
    )
  }

  async spanSummary(): Promise<string> {
    await settled()
    return squash(
      document.querySelector('[data-test-trace-panel] [data-test-span-summary]')?.textContent ?? '',
    )
  }

  /** Clicks the bar of the flame graph whose name starts with the span name. */
  async pickBar(name: string): Promise<void> {
    await settled()
    const bar = [
      ...document.querySelectorAll<HTMLElement>('[data-test-trace-panel] [data-test-flame-bar]'),
    ].find(b => squash(b.textContent ?? '').startsWith(name))
    if (!bar) throw new Error(`No bar ${name}`)
    await click(bar)
  }

  /** Follows "Open full page". */
  async openFullPage(): Promise<void> {
    await this.elementBy(role('link', { name: /^Open full page/ })).click()
  }
}
host(role('region', { name: 'Trace beside the replay' }))(TracePanelHarness)

/**
 * The page in the iframe of the replay player. rrweb hides the iframe from the accessibility
 * tree, so the methods use test ids and text, not roles.
 */
export class ReplayPageHarness extends ComponentHarness {
  /** The text of the element with `data-test-<id>`. */
  async textOf(id: string): Promise<string> {
    return (await this.elementBy(testId(id)).text()).trim()
  }

  async hasText(value: string): Promise<boolean> {
    return (await this.elementBy(text(value)).count()) > 0
  }
}
host(frame(testId('replay-frame')))(ReplayPageHarness)

/** One condition as the rows give it. */
export interface ConditionRowValues {
  kind?: string
  threshold?: string
  span?: string
  vital?: string
}

/** `<AlertConditionsControl>`: a group named "Conditions", with one list item for each. */
export class AlertConditionsHarness extends ComponentHarness {
  /** Each condition as `<kind> <vital or span> <threshold>`, with `-` for a field it has not. */
  async conditions(): Promise<string[]> {
    const count = await this.elementBy(role('listitem')).count()
    const rows: string[] = []
    for (let n = 1; n <= count; n++) {
      const field = async (name: string) => {
        const input = this.elementBy(label(`${name} of condition ${n}`))
        return (await input.count()) ? (await input.inputValue()) || '-' : '-'
      }
      const kind = await field('Kind')
      const detail = kind === 'vital' ? await field('Vital') : await field('Span')
      rows.push(`${kind} ${detail} ${await field('Threshold')}`)
    }
    return rows
  }

  async add(): Promise<void> {
    await this.elementBy(role('button', { name: 'Add a condition' })).click()
  }

  async set(n: number, values: ConditionRowValues): Promise<void> {
    if (values.kind !== undefined)
      await this.elementBy(label(`Kind of condition ${n}`)).selectOption(values.kind)
    if (values.vital !== undefined)
      await this.elementBy(label(`Vital of condition ${n}`)).selectOption(values.vital)
    if (values.span !== undefined)
      await this.elementBy(label(`Span of condition ${n}`)).fill(values.span)
    if (values.threshold !== undefined)
      await this.elementBy(label(`Threshold of condition ${n}`)).fill(values.threshold)
  }

  async remove(n: number): Promise<void> {
    await this.elementBy(role('button', { name: `Remove condition ${n}` })).click()
  }
}
host(role('group', { name: 'Conditions' }))(AlertConditionsHarness)
