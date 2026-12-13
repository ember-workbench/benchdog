import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig } from '@harnessed-ts/core'
import { ember } from '@harnessed-ts/ember'

const squash = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim()

/**
 * A chart of hour buckets (`<HourBars>`, the console API data PRD): one bar for each hour, and a
 * marker for each change. Each reading looks in the document, so the harness works in an app test
 * and in a Jig story.
 *
 *   const chart = new HourBarsHarness()
 *   await chart.bars().should.eql([0, 0, 2, 1])
 *   await chart.markers().should.eql(['3 flag.update'])
 */
export class HourBarsHarness extends ComponentHarness {
  constructor(env: EnvConfig = ember()) {
    super(env)
  }

  private chart(name?: string): HTMLElement | null {
    const charts = [...document.querySelectorAll<HTMLElement>('[data-test-hour-bars]')]
    return name ? (charts.find(c => c.dataset.testHourBars === name) ?? null) : (charts[0] ?? null)
  }

  /** The count of each bar, oldest first. `[]` when there is no chart. */
  async bars(name?: string): Promise<number[]> {
    return [...(this.chart(name)?.querySelectorAll<HTMLElement>('[data-test-hour-bar]') ?? [])].map(
      bar => Number(bar.dataset.count),
    )
  }

  /** The errors of each bar, oldest first (a chart with an error part). */
  async errors(name?: string): Promise<number[]> {
    return [...(this.chart(name)?.querySelectorAll<HTMLElement>('[data-test-hour-bar]') ?? [])].map(
      bar => Number(bar.dataset.errors ?? 0),
    )
  }

  /** Each marker as `<bar index> <label>`. */
  async markers(name?: string): Promise<string[]> {
    return [
      ...(this.chart(name)?.querySelectorAll<HTMLElement>('[data-test-hour-marker]') ?? []),
    ].map(m => `${m.dataset.index} ${squash(m.textContent)}`)
  }

  /** The accessible name of the chart, or `''` when there is no chart. */
  async label(name?: string): Promise<string> {
    return this.chart(name)?.getAttribute('aria-label') ?? ''
  }
}
Harness({ host: testId('hour-bars') })(HourBarsHarness, undefined as never)
