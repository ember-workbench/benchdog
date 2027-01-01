import { module, test } from 'qunit'

import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'

import { demoFetch } from 'benchdog-dashboard/demo'
import { HERO_TRACE_ID } from 'benchdog-dashboard/demo-observe'
import { ReplayIndex } from 'benchdog-dashboard/replay-index'

const BASE = 'http://benchdog.demo/api'
const DAY = 86_400_000

/** The Observe query routes of the live demo, as a harness. No method uses the DOM. */
class DemoObserveHarness extends ComponentHarness {
  static async start(): Promise<DemoObserveHarness> {
    const harness = new DemoObserveHarness({ driver: 'none' })
    harness.send = await demoFetch(BASE)
    return harness
  }

  send!: (url: string, init: RequestInit) => Promise<Response>

  private async read<T>(path: string, query: Record<string, string> = {}): Promise<T> {
    const q = new URLSearchParams({ environment: 'staging', ...query })
    const response = await this.send(`${BASE}${path}?${q}`, { method: 'GET' })
    if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`)
    return (await response.json()) as T
  }

  /** The range of the last 7 days, as the pages ask for it. */
  private week() {
    const to = Date.now() + 1
    return { from: new Date(to - 7 * DAY).toISOString(), to: new Date(to).toISOString() }
  }

  /**
   * The "Open trace" of each row of a replay that has a trace (FR-16): `on` when the trace is
   * kept and has the span of the row, `off` when the trace is not kept, and `no span` when the
   * trace is kept but does not have the span (the trace page would select nothing).
   */
  async traceLinks(
    replayId: string,
  ): Promise<{ someOn: boolean; off: string[]; noSpan: string[] }> {
    const replay = await this.read<{ events: unknown[] }>(`/observe/replays/${replayId}`)
    const { traces } = await this.read<{ traces: string[] }>(`/observe/replays/${replayId}/traces`)
    const index = new ReplayIndex(replay.events)
    const rows = [...index.activity, ...index.network].filter(r => r.traceId)
    const seen = new Set<string>()
    const result = { on: 0, off: [] as string[], noSpan: [] as string[] }
    for (const row of rows) {
      const key = `${row.traceId}/${row.spanId}`
      if (seen.has(key)) continue
      seen.add(key)
      if (!traces.includes(row.traceId!)) {
        result.off.push(row.text)
        continue
      }
      const { spans } = await this.read<{ spans: { spanId: string }[] }>(
        `/observe/traces/${row.traceId}`,
      )
      if (spans.some(span => span.spanId === row.spanId)) result.on++
      else result.noSpan.push(row.text)
    }
    return { someOn: result.on > 0, off: result.off, noSpan: result.noSpan }
  }

  /** The event names with a count in the last 7 days. */
  async eventNames(): Promise<string[]> {
    const { counts } = await this.read<{ counts: { name: string }[] }>('/observe/events', {
      ...this.week(),
      interval: 'day',
    })
    return [...new Set(counts.map(c => c.name))].sort()
  }

  /** The event names that have rejects. */
  async rejectNames(): Promise<string[]> {
    const { rejects } = await this.read<{ rejects: { name: string }[] }>(
      '/observe/events/rejects',
      this.week(),
    )
    return [...new Set(rejects.map(r => r.name))].sort()
  }

  /** The event names of the events file. */
  async schemaNames(): Promise<string[]> {
    const config = await this.read<{ events: { events: Record<string, unknown> } | null }>(
      '/observe/config',
    )
    return Object.keys(config.events?.events ?? {}).sort()
  }

  /** The results of each experiment, in short. */
  async experiments(): Promise<string[]> {
    const { experiments } = await this.read<{ experiments: { key: string }[] }>(
      '/observe/experiments',
    )
    const lines: string[] = []
    for (const { key } of experiments) {
      const r = await this.read<{
        srm: { mismatch: boolean }
        metrics: { role: string; comparisons: { significant: boolean; harmful: boolean }[] }[]
      }>(`/observe/experiments/${key}/results`)
      lines.push(
        `${key} mismatch ${r.srm.mismatch} ` +
          r.metrics
            .map(m =>
              m.comparisons
                .map(c => `${m.role} significant ${c.significant} harmful ${c.harmful}`)
                .join(' '),
            )
            .join(', '),
      )
    }
    return lines
  }

  /** The states of the issues, and how many issues have each one. */
  async issueStates(): Promise<Record<string, number>> {
    const { issues } = await this.read<{ issues: { state: string }[] }>('/observe/issues')
    const states: Record<string, number> = {}
    for (const i of issues) states[i.state] = (states[i.state] ?? 0) + 1
    return states
  }

  /** The releases of the issues. */
  async issueReleases(): Promise<string[]> {
    const { issues } = await this.read<{ issues: { releases: { release: string }[] }[] }>(
      '/observe/issues',
    )
    return [...new Set(issues.flatMap(i => i.releases.map(r => r.release)))].sort()
  }

  /** The number of traces that the Traces page lists, and of the traces with an error. */
  async traceCounts(): Promise<{ some: boolean; errors: boolean; newest: string }> {
    const { traces } = await this.read<{ traces: { traceId: string }[] }>(
      '/observe/traces',
      this.week(),
    )
    const failed = await this.read<{ traces: unknown[] }>('/observe/traces', {
      ...this.week(),
      errors: 'true',
    })
    return {
      some: traces.length >= 20,
      errors: failed.traces.length > 0,
      newest: traces[0]?.traceId ?? '',
    }
  }

  /** The spans of a trace as `<service> <name>`, in order of start. */
  async trace(id: string): Promise<string[]> {
    const { spans } = await this.read<{ spans: { serviceName: string; name: string }[] }>(
      `/observe/traces/${id}`,
    )
    return spans.map(s => `${s.serviceName} ${s.name}`)
  }

  /** The AI models of the last 7 days. */
  async aiProviders(): Promise<string[]> {
    const { models } = await this.read<{ models: { provider: string }[] }>(
      '/observe/ai',
      this.week(),
    )
    return [...new Set(models.map(m => m.provider))].sort()
  }

  /** The levels and the services of the last 500 logs, and if the hero trace has 3 logs. */
  async logs(): Promise<{ levels: string[]; services: string[]; hero: boolean }> {
    const { logs } = await this.read<{ logs: { severityText: string; serviceName: string }[] }>(
      '/observe/logs',
      { ...this.week(), limit: '500' },
    )
    const hero = await this.read<{ logs: unknown[] }>('/observe/logs', {
      ...this.week(),
      traceId: HERO_TRACE_ID,
    })
    return {
      levels: [...new Set(logs.map(l => l.severityText).filter(Boolean))].sort(),
      services: [...new Set(logs.map(l => l.serviceName))].sort(),
      hero: hero.logs.length >= 3,
    }
  }

  /** The number of replays, and the number of events of each one (more than 0). */
  async replays(): Promise<{ count: number; played: boolean }> {
    const { replays } = await this.read<{ replays: { replayId: string }[] }>(
      '/observe/replays',
      this.week(),
    )
    let played = true
    for (const { replayId } of replays) {
      const { events } = await this.read<{ events: unknown[] }>(`/observe/replays/${replayId}`)
      if (events.length < 3) played = false
    }
    return { count: replays.length, played }
  }

  /** The alert rules and the channels, as counts. */
  async alerts(): Promise<{ rules: number; channels: number }> {
    const a = await this.read<{ rules: unknown[]; channels: unknown[] }>('/observe/alerts')
    return { rules: a.rules.length, channels: a.channels.length }
  }

  /** What the Privacy and Consent pages show: redaction rules, unmask selectors, consent mode. */
  async privacy(): Promise<{ redact: boolean; unmask: boolean; consent: string }> {
    const { rules } = await this.read<{
      rules: { redact?: unknown[]; unmask?: unknown[]; consent?: { mode: string } }
    }>('/observe/config')
    return {
      redact: (rules.redact?.length ?? 0) >= 2,
      unmask: (rules.unmask?.length ?? 0) >= 1,
      consent: rules.consent?.mode ?? '',
    }
  }

  /** The releases with source maps. */
  async sourceMapReleases(): Promise<number> {
    const { releases } = await this.read<{ releases: unknown[] }>('/observe/releases')
    return releases.length
  }
}
Harness({ host: testId('demo-observe') as Selector })(
  DemoObserveHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)

module('Unit | demo Observe data', function () {
  test('each Observe query route of the demo gives data', async function () {
    const demo = await DemoObserveHarness.start()

    await demo
      .eventNames()
      .should.eql([
        'checkout_started',
        'feature_flag.evaluation',
        'order_placed',
        'page_view',
        'payment_failed',
      ])
    await demo.rejectNames().should.eql(['checkout_started', 'order_placed'])
    await demo
      .schemaNames()
      .should.eql([
        'checkout_started',
        'feature_flag.evaluation',
        'order_placed',
        'page_view',
        'payment_failed',
        'signup_completed',
      ])

    await demo
      .experiments()
      .should.eql([
        'new-checkout-revenue mismatch false primary significant true harmful false, guardrail significant false harmful false',
      ])

    await demo.issueStates().should.eql({ open: 5, regressed: 1 })
    await demo.issueReleases().should.eql(['1.1', '1.2'])

    // Page load 3 (the orders page) comes after the checkout story, so its API trace is the newest.
    await demo
      .traceCounts()
      .should.eql({ some: true, errors: true, newest: '2af7651916cd43dd8448eb211c80319d' })
    await demo
      .trace(HERO_TRACE_ID)
      .should.eql([
        'shop-web click [data-test-place-order]',
        'shop-web route checkout.confirm',
        'shop-web POST /orders',
        'shop-api OrdersController#create',
        'shop-api SELECT products',
        'shop-api INSERT orders',
        'shop-api chat claude-sonnet-4-5',
        'shop-worker ReceiptJob perform',
      ])
    await demo.aiProviders().should.eql(['anthropic'])

    await demo.logs().should.eql({
      levels: ['DEBUG', 'ERROR', 'INFO', 'WARN'],
      services: ['shop-api', 'shop-notify', 'shop-recs', 'shop-web', 'shop-worker'],
      hero: true,
    })

    await demo.replays().should.eql({ count: 3, played: true })
    await demo.alerts().should.eql({ rules: 3, channels: 2 })
    await demo.privacy().should.eql({ redact: true, unmask: true, consent: 'opt-in' })
    await demo.sourceMapReleases().should.equal(1)
  })

  // WI-15 (FR-16): each demo replay has kept traces, and each link that is on selects its span.
  // The hero replay keeps one link off, to show the off state.
  test('each demo replay has kept traces that have the span of each row', async function () {
    const demo = await DemoObserveHarness.start()
    await demo.traceLinks('replay-product').should.eql({ someOn: true, off: [], noSpan: [] })
    await demo.traceLinks('replay-checkout').should.eql({
      someOn: true,
      off: ['Click [data-test-edit-card]'],
      noSpan: [],
    })
    await demo.traceLinks('replay-orders').should.eql({ someOn: true, off: [], noSpan: [] })
  })
})
