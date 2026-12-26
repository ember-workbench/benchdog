import '@harnessed-ts/should/register'

import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'
import type {
  CodeQuery,
  EventCountQuery,
  LogQuery,
  ReplayQuery,
  ObserveStore,
  PrivacyStore,
  SourceMapStore,
  TimeRange,
  TraceQuery,
  AlertMetric,
} from '@benchdog-ts/core'
import { beforeAll, describe, it } from 'vitest'

import type { OtlpLogsRequest, OtlpTracesRequest } from '../src/index.js'
import { contractData } from './fixture.js'

/** A store and a way to put OTLP data in it: the memory store, or the Collector and ClickHouse. */
export interface ContractTarget {
  store: ObserveStore & PrivacyStore & SourceMapStore
  ingest(data: { logs: OtlpLogsRequest; traces: OtlpTracesRequest }): Promise<void>
}

/** An {@link ObserveStore} as a harness. The results are plain data for `should`. */
export class ObserveStoreHarness extends ComponentHarness {
  /** `run` is the prefix of the environment names of one contract run. */
  static create(
    store: ObserveStore & PrivacyStore & SourceMapStore,
    run = '',
  ): ObserveStoreHarness {
    const harness = new ObserveStoreHarness({ driver: 'none' })
    harness.store = store
    harness.prefix = run ? `${run}-` : ''
    return harness
  }

  store!: ObserveStore & PrivacyStore & SourceMapStore
  prefix = ''

  /**
   * Each issue as `<fingerprint 1st char> <type> <message> <count> <first>-<last> <releases>`,
   * with the times as `hh:mm:ss`.
   */
  async issues(range: TimeRange): Promise<string[]> {
    const time = (iso: string) => iso.slice(11, 19)
    return (await this.store.issues(this.prefix + 'errors', range)).map(
      i =>
        `${i.fingerprint[0]} ${i.type} ${i.message} ${i.count} ${time(i.firstSeen)}-${time(i.lastSeen)} ${i.releases.map(r => `${r.release}@${time(r.firstSeen)}-${time(r.lastSeen)}`).join(',')}`,
    )
  }

  /** The users of each issue as `<fingerprint 1 char> <users>`, with `-` for `null`. */
  async issueUsers(range: TimeRange): Promise<string[]> {
    return (await this.store.issues(this.prefix + 'errors', range)).map(
      i => `${i.fingerprint[0]} ${i.users ?? '-'}`,
    )
  }

  /** The error records of each issue by hour, as `<fingerprint 1 char> <bucket ISO> <count>`. */
  async issueHours(range: TimeRange): Promise<string[]> {
    return (await this.store.issueHours(this.prefix + 'errors', range)).map(
      h => `${h.fingerprint[0]} ${new Date(h.bucket * 1000).toISOString()} ${h.count}`,
    )
  }

  /** The browsers of one issue as `<browser> <count>` (FR-6 of the console API data PRD). */
  async issueBrowsers(fingerprint: string, range: TimeRange): Promise<string[]> {
    return (await this.store.issueBrowsers(this.prefix + 'errors', { ...range, fingerprint })).map(
      b => `${b.browser} ${b.count}`,
    )
  }

  /** Each trace as `<trace id 4 chars> <root> <root service> <spans> <errors> <duration ms>`. */
  async searchTraces(environment: string, query: TraceQuery): Promise<string[]> {
    const traces = await this.store.searchTraces(this.prefix + environment, query)
    return traces.map(
      t =>
        `${t.traceId.slice(0, 4)} ${t.rootName} ${t.rootService.replace(this.prefix, '')} ${t.spanCount} ${t.errorCount} ${t.durationNs / 1e6}`,
    )
  }

  /**
   * The time by service of each trace as `<trace id 4 chars> s<service count>
   * <service:ms,...>`, the services sorted.
   */
  async traceServices(environment: string, query: TraceQuery): Promise<string[]> {
    const traces = await this.store.searchTraces(this.prefix + environment, this.service(query))
    return traces.map(
      t =>
        `${t.traceId.slice(0, 4)} s${t.serviceCount} ${Object.entries(t.services)
          .map(([key, ms]) => `${key.replace(this.prefix, '')}:${ms}`)
          .sort()
          .join(',')}`,
    )
  }

  /** The value of an alert metric in an environment, or `null`. */
  async alertMetric(environment: string, range: TimeRange, metric: AlertMetric) {
    return this.store.alertMetric(this.prefix + environment, range, metric)
  }

  /** Each replay as `<id> <start>-<end> <chunks> <session> <user> <anonymous id>` (`-` for none). */
  async replays(query: ReplayQuery): Promise<string[]> {
    const time = (iso: string) => iso.slice(11, 19)
    return (await this.store.replays(this.prefix + 'replay', query)).replays.map(
      r =>
        `${r.replayId} ${time(r.start)}-${time(r.end)} ${r.chunks} ${r.sessionId || '-'} ${r.userId || '-'} ${r.anonymousId || '-'}`,
    )
  }

  /**
   * The summary of each replay as `<id> p<page> <entry URL> <device> e<errors> f<failed>
   * r<rage> d<dead> c<console errors> a<active ms> <release>` (`-` for none).
   */
  async replaySummaries(query: ReplayQuery): Promise<string[]> {
    return (await this.store.replays(this.prefix + 'replay', query)).replays.map(
      r =>
        `${r.replayId} p${r.pageLoad} ${r.entryUrl || '-'} ${r.device || '-'} e${r.errors} f${r.failedRequests} r${r.rageClicks} d${r.deadClicks} c${r.consoleErrors} a${r.activeMs} ${r.release || '-'}`,
    )
  }

  /** The ids of the replays that match the query, the newest first. */
  async replayIds(query: ReplayQuery): Promise<string[]> {
    return (await this.store.replays(this.prefix + 'replay', query)).replays.map(r => r.replayId)
  }

  /** The number of replays in the range, before the filters. */
  async replayTotal(query: ReplayQuery): Promise<number> {
    return (await this.store.replays(this.prefix + 'replay', query)).total
  }

  /** The number of sessions in the range, before the filters (a replay with no session is one). */
  async replaySessions(query: ReplayQuery): Promise<number> {
    return (await this.store.replays(this.prefix + 'replay', query)).sessions
  }

  /** The metadata of a replay as one line, or `none`. */
  async replayMeta(replayId: string): Promise<string> {
    const meta = await this.store.replayMeta(this.prefix + 'replay', replayId)
    if (!meta) return 'none'
    const loads = meta.pageLoads.map(p => `${p.pageLoad}:${p.replayId}:${p.entryUrl || '-'}`)
    return `${meta.sessionId || '-'} p${meta.pageLoad} [${loads.join(' ')}] ${meta.userId || '-'} ${meta.device || '-'} ${meta.release || '-'}`
  }

  /** The ids of the kept traces of a replay in a range. */
  async replayTraces(replayId: string, range: TimeRange): Promise<string[]> {
    return this.store.replayTraces(this.prefix + 'replay', { ...range, replayId })
  }

  /** The error records of a replay in a range as `<hh:mm:ss> <type> <message>`. */
  async replayErrors(replayId: string, range: TimeRange): Promise<string[]> {
    const records = await this.store.replayErrors(this.prefix + 'replay', { ...range, replayId })
    return records.map(
      r =>
        `${r.timestamp.slice(11, 19)} ${r.attributes['exception.type']} ${r.attributes['exception.message']}`,
    )
  }

  /** The `seq` of each chunk of a replay, and the `seq` in its events. */
  async replayChunks(replayId: string): Promise<string[]> {
    const chunks = await this.store.replayChunks(this.prefix + 'replay', replayId)
    return chunks.map(c => {
      const [event] = JSON.parse(c.events) as { data: { seq: number } }[]
      return `${c.seq} ${event?.data.seq}`
    })
  }

  /** Each model as `<provider> <model> <calls> <errors> <in> <out> <cost> <mean ms>`. */
  async aiUsage(range: TimeRange): Promise<string[]> {
    const usage = await this.store.aiUsage(this.prefix + 'ai', range)
    return usage.map(
      u =>
        `${u.provider} ${u.model} ${u.calls} ${u.errors} ${u.inputTokens} ${u.outputTokens} ${u.costUsd.toFixed(5)} ${u.meanDurationNs / 1e6}`,
    )
  }

  /** Each error record of an issue as `<hh:mm:ss> <release or -> <message> <trace id>`. */
  async issueEvents(fingerprint: string, range: TimeRange, limit: number): Promise<string[]> {
    const events = await this.store.issueEvents(this.prefix + 'errors', {
      ...range,
      fingerprint,
      limit,
    })
    return events.map(
      e =>
        `${e.timestamp.slice(11, 19)} ${e.resource['service.version'] ?? '-'} ${e.attributes['exception.message']} ${e.traceId}`,
    )
  }

  async putSourceMap(release: string, file: string, map: string, uploadedAt: string) {
    await this.store.putSourceMap(this.prefix + 'errors', { release, file, map, uploadedAt })
  }

  /** The source maps of a release as `<file> <map>`. */
  async sourceMaps(release: string): Promise<string[]> {
    const maps = await this.store.sourceMaps(this.prefix + 'errors', release)
    return maps.map(m => `${m.file} ${m.map}`).sort()
  }

  /** The releases with source maps as `<release> <files> <uploadedAt>`. */
  async sourceMapReleases(): Promise<string[]> {
    const releases = await this.store.sourceMapReleases(this.prefix + 'errors')
    return releases.map(r => `${r.release} ${[...r.files].sort().join(',')} ${r.uploadedAt}`)
  }

  /** Records a consent choice and an alias for the actor. */
  async recordFor(environment: string, actor: string, anonymousId: string): Promise<void> {
    const env = this.prefix + environment
    const at = new Date().toISOString()
    await this.store.recordConsent({
      environment: env,
      at,
      subject: actor,
      actor,
      anonymousId: null,
      choice: { analytics: true },
      gpc: false,
      version: 'v1',
    })
    await this.store.alias({ environment: env, at, anonymousId, actor })
  }

  /** The export of a person: the ids, the event names in time order, and the counts. */
  async exportOf(environment: string, subject: string) {
    const found = await this.store.exportSubject(this.prefix + environment, subject)
    return {
      ids: found.ids,
      events: found.events.map(e => e.eventName),
      consent: found.consent.map(c => `${c.subject} ${c.version} ${JSON.stringify(c.choice)}`),
      aliases: found.aliases.map(a => `${a.anonymousId} ${a.actor}`),
    }
  }

  /** Each unit of the experiment `checkout` as `<unit> <variant> <value> <pre>`. */
  async units(aggregate: 'count' | 'sum' | 'conversion', range: TimeRange): Promise<string[]> {
    const units = await this.store.experimentUnits(this.prefix + 'experiment', {
      ...range,
      flag: 'checkout',
      metric: {
        id: 'm',
        event: 'purchase',
        aggregate,
        ...(aggregate === 'sum' ? { property: 'total' } : {}),
        windowDays: 1,
        direction: 'increase',
      },
    })
    return units.map(u => `${u.unit} ${u.variant} ${u.value} ${u.pre}`)
  }

  async deleteSubject(environment: string, subject: string): Promise<void> {
    await this.store.deleteSubject(this.prefix + environment, subject)
  }

  /** Each count as `<bucket> <name> <count>`. */
  async eventCounts(environment: string, query: EventCountQuery): Promise<string[]> {
    const counts = await this.store.eventCounts(this.prefix + environment, query)
    return counts.map(c => `${c.bucket} ${c.name} ${c.count}`)
  }

  /** Each exposure count of `experiment` as `<flag> <bucket ISO> <count>`. */
  async exposureCounts(range: TimeRange): Promise<string[]> {
    const counts = await this.store.exposureCounts(this.prefix + 'experiment', range)
    return counts.map(c => `${c.flag} ${new Date(c.bucket * 1000).toISOString()} ${c.count}`)
  }

  /** The users of each event name as `<name> <users>`, with `-` for a name with no identity. */
  async eventUsers(environment: string, range: TimeRange): Promise<string[]> {
    const users = await this.store.eventUsers(this.prefix + environment, range)
    return users.map(u => `${u.name} ${u.users ?? '-'}`)
  }

  /** Each reject count as `<name> <reason> <count>`. */
  async rejectCounts(environment: string, query: TimeRange): Promise<string[]> {
    const counts = await this.store.rejectCounts(this.prefix + environment, query)
    return counts.map(c => `${c.name} ${c.reason} ${c.count}`)
  }

  /** Each span as `<parent or -> <id> <name> <kind> <status> <duration ns>`. */
  async trace(environment: string, traceId: string): Promise<string[]> {
    return (await this.store.trace(this.prefix + environment, traceId)).map(
      s =>
        `${s.parentSpanId || '-'} ${s.spanId} ${s.name} ${s.kind} ${s.statusCode} ${s.durationNs}`,
    )
  }

  async spanAttributes(environment: string, traceId: string, spanId: string) {
    const span = (await this.store.trace(this.prefix + environment, traceId)).find(
      s => s.spanId === spanId,
    )
    return span ? { attributes: span.attributes, timestamp: span.timestamp } : null
  }

  /** Each log record as `<severity> <body>`. */
  async logs(environment: string, query: LogQuery): Promise<string[]> {
    return (await this.store.logs(this.prefix + environment, query)).map(
      l => `${l.severityText} ${l.body}`,
    )
  }

  /** Each file of `code` as `<file> <service> s<spans> e<errors> l<logs>`. */
  async codeFiles(query: CodeQuery): Promise<string[]> {
    const files = await this.store.codeFiles(this.prefix + 'code', this.service(query))
    return files.map(
      f => `${f.file} ${f.service.replace(this.prefix, '')} s${f.spans} e${f.errors} l${f.logs}`,
    )
  }

  /**
   * Each line of a file of `code` as `<line> <function> <service> s<spans> p<p95 ms>
   * e<errors> [<first char of each issue>] <logs> t<trace id 4 chars> r<replay> c<context>`
   * (`-` for none). The context is `<start>:<first line>`.
   */
  async codeLines(query: CodeQuery & { file: string }): Promise<string[]> {
    const lines = await this.store.codeLines(this.prefix + 'code', this.service(query))
    return lines.map(l =>
      [
        l.line,
        l.function,
        l.service.replace(this.prefix, ''),
        `s${l.spans}`,
        `p${l.p95Ms}`,
        `e${l.errors}`,
        `[${l.issues.map(i => i[0]).join(',')}]`,
        JSON.stringify(Object.fromEntries(Object.entries(l.logs).sort())),
        `t${l.newestTraceId?.slice(0, 4) ?? '-'}`,
        `r${l.newestReplayId ?? '-'}`,
        `c${l.context ? `${l.context.start}:${l.context.lines[0]}` : '-'}`,
      ].join(' '),
    )
  }

  /**
   * The facets of a trace search of `code` as `services <name:count,...> ok<n> error<n>
   * releases <release:count,...> d<durations> p<p50>/<p95>/<p99>`.
   */
  async traceFacets(query: TraceQuery, environment = 'code'): Promise<string> {
    const f = await this.store.traceFacets(this.prefix + environment, this.service(query))
    const counts = (map: Record<string, number>) =>
      Object.entries(map)
        .map(([key, n]) => `${key.replace(this.prefix, '')}:${n}`)
        .sort()
        .join(',')
    return `services ${counts(f.services)} ok${f.status.ok} error${f.status.error} releases ${counts(f.releases)} d${f.durationsMs.join(',')} p${f.p50Ms}/${f.p95Ms}/${f.p99Ms}`
  }

  /** The hours of the facets (WI-3 of the console API data PRD) as `<bucket ISO> <traces> <errors>`. */
  async traceHours(query: TraceQuery, environment = 'code'): Promise<string[]> {
    const f = await this.store.traceFacets(this.prefix + environment, this.service(query))
    return f.hours.map(h => `${new Date(h.bucket * 1000).toISOString()} ${h.traces} ${h.errors}`)
  }

  /** The query with the run prefix on its service. */
  private service<T extends { service?: string }>(query: T): T {
    return query.service === undefined ? query : { ...query, service: this.prefix + query.service }
  }

  async firstLog(environment: string, query: LogQuery) {
    const [log] = await this.store.logs(this.prefix + environment, query)
    return log
      ? { traceId: log.traceId, attributes: log.attributes, timestamp: log.timestamp }
      : null
  }
}
Harness({ host: testId('benchdog-observe-store') as Selector })(
  ObserveStoreHarness as abstract new (
    env: EnvConfig,
    parentScope?: readonly Selector[],
  ) => unknown,
  undefined as never,
)

// The data is from today, so that the TTL of ClickHouse keeps it.
const DAY_MS = 86_400_000
const day = Math.floor(Date.now() / DAY_MS) * DAY_MS
const at = (hours: number, minutes = 0) =>
  new Date(day + hours * 3_600_000 + minutes * 60_000).toISOString()
const date = at(0).slice(0, 10)
const range = { from: at(9), to: at(12) }

/** The behavior that each {@link ObserveStore} must have. */
export function observeStoreContract(
  name: string,
  makeTarget: () => Promise<ContractTarget>,
): void {
  describe(name, () => {
    const run = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    let store: ObserveStoreHarness

    beforeAll(async () => {
      const target = await makeTarget()
      await target.ingest(contractData(run, day + 10 * 3_600_000))
      store = ObserveStoreHarness.create(target.store, run)
    })

    it('counts the events of an environment for each hour', async () => {
      await store
        .eventCounts('production', { ...range, interval: 'hour' })
        .should.eql([
          `${at(10)} cart.viewed 1`,
          `${at(10)} checkout.completed 2`,
          `${at(11)} checkout.completed 1`,
        ])
    })

    it('counts the events for each day, and for one name', async () => {
      await store
        .eventCounts('production', { ...range, interval: 'day', name: 'checkout.completed' })
        .should.eql([`${at(0)} checkout.completed 3`])
    })

    it('counts only the events in the time range', async () => {
      await store
        .eventCounts('production', {
          from: at(10, 1),
          to: at(11),
          interval: 'hour',
        })
        .should.eql([`${at(10)} cart.viewed 1`, `${at(10)} checkout.completed 1`])
    })

    it('keeps the environments apart', async () => {
      await store
        .eventCounts('development', { ...range, interval: 'day' })
        .should.eql([`${at(0)} checkout.completed 1`])
      await store.eventCounts('staging', { ...range, interval: 'day' }).should.eql([])
    })

    it('counts the rejected events by name and reason, apart from the events', async () => {
      await store
        .rejectCounts('production', range)
        .should.eql([
          'checkout.completed REQUIRED /order_id 2',
          'checkout.started UNKNOWN_EVENT  1',
        ])
      await store.rejectCounts('development', range).should.eql([])
    })

    it('gives the spans of a trace in start order', async () => {
      await store
        .trace('production', '0af7651916cd43dd8448eb211c80319c')
        .should.eql([
          '- b7ad6b7169203331 POST /checkout Server Error 250000000',
          'b7ad6b7169203331 c8be7c827a314442 SELECT orders Client Unset 20000000',
        ])
    })

    it('gives span attributes as strings, and the time with nanoseconds', async () => {
      await store
        .spanAttributes('production', '0af7651916cd43dd8448eb211c80319c', 'b7ad6b7169203331')
        .should.eql({
          attributes: { 'http.request.method': 'POST', 'http.response.status_code': '500' },
          timestamp: `${date}T10:00:01.000000000Z`,
        })
    })

    it('gives no spans for an unknown trace, or a trace of another environment', async () => {
      await store.trace('production', 'ffffffffffffffffffffffffffffffff').should.eql([])
      await store.trace('development', '0af7651916cd43dd8448eb211c80319c').should.eql([])
    })

    it('gives the log records, newest first, with no events', async () => {
      await store
        .logs('production', { ...range, limit: 50 })
        .should.eql(['WARN Slow payment provider', 'INFO Payment accepted for order 42'])
    })

    it('finds log records by text in any letter case, and by trace', async () => {
      await store
        .logs('production', { ...range, q: 'PAYMENT ACCEPTED', limit: 50 })
        .should.eql(['INFO Payment accepted for order 42'])
      await store
        .firstLog('production', {
          ...range,
          traceId: '0af7651916cd43dd8448eb211c80319c',
          limit: 50,
        })
        .should.eql({
          traceId: '0af7651916cd43dd8448eb211c80319c',
          attributes: { 'order.id': '42' },
          timestamp: `${date}T10:00:01.000000000Z`,
        })
    })

    it('finds the text as one piece: parts of words, short words and phrases', async () => {
      await store
        .logs('production', { ...range, q: 'ccepted FO', limit: 50 })
        .should.eql(['INFO Payment accepted for order 42'])
      await store
        .logs('production', { ...range, q: 'r 42', limit: 50 })
        .should.eql(['INFO Payment accepted for order 42'])
      await store
        .logs('production', { ...range, q: 'payment', limit: 50 })
        .should.eql(['WARN Slow payment provider', 'INFO Payment accepted for order 42'])
      await store.logs('production', { ...range, q: 'payment order', limit: 50 }).should.eql([])
    })

    it('searches a text of 3,000 words', async () => {
      const words = Array.from({ length: 3000 }, (_, i) => `w${String(i).padStart(4, '0')}`)
      await store.logs('production', { ...range, q: words.join(' '), limit: 50 }).should.eql([])
    })

    it('finds nothing for a text with a backslash, a tab or a new line', async () => {
      for (const q of ['C:\\new', 'a\tb', 'a\nb', 'end\\']) {
        await store.logs('production', { ...range, q, limit: 50 }).should.eql([])
      }
    })

    it('gives at most limit log records', async () => {
      await store
        .logs('production', { ...range, limit: 1 })
        .should.eql(['WARN Slow payment provider'])
    })

    const PAY = 'app/services/payment_service.rb'

    it('lists the files with telemetry: the most errors first, then the most spans', async () => {
      await store
        .codeFiles(range)
        .should.eql([
          `${PAY} shop s3 e2 l3`,
          'web/src/checkout.ts web s1 e1 l0',
          '/app/app/services/payment_service.rb shop s1 e0 l0',
          'app/controllers/orders_controller.rb shop s1 e0 l0',
          'myapp/services/payment_service.rb shop s1 e0 l0',
        ])
    })

    it('filters the files by release, service and file, and by time', async () => {
      await store
        .codeFiles({ ...range, release: '2026.12.4' })
        .should.eql(['web/src/checkout.ts web s1 e1 l0'])
      await store
        .codeFiles({ ...range, service: 'shop', file: PAY })
        .should.eql([`${PAY} shop s3 e2 l3`, '/app/app/services/payment_service.rb shop s1 e0 l0'])
      await store.codeFiles({ ...range, service: 'web', file: PAY }).should.eql([])
      await store.codeFiles({ from: at(11), to: at(12) }).should.eql([])
    })

    it('gives each line of a file: spans, p95, errors, issues, logs and the newest links', async () => {
      await store
        .codeLines({ ...range, file: PAY })
        .should.eql([
          '18 PaymentService#charge shop s2 p300 e0 [] {} t5af7 r- c-',
          '19 PaymentService#refund shop s0 p0 e0 [] {"DEBUG":1} t- r- c-',
          '26 PaymentService#charge shop s0 p0 e0 [] {"INFO":1,"WARN":1} t5af7 r- c-',
          '27 PaymentService#charge shop s0 p0 e2 [e] {} t5af7 rreplay-9 c24:new',
          '41 PaymentService#refund shop s1 p50 e0 [] {} t5af7 r- c-',
          '48 PaymentService#sync shop s1 p20 e0 [] {} t5af7 r- c-',
        ])
    })

    it('finds a file of a deploy by its end only after a slash, and filters the lines', async () => {
      await store
        .codeLines({ ...range, file: 'services/payment_service.rb', release: '1.2' })
        .should.eql([
          '5 Other#sync shop s1 p10 e0 [] {} t5af7 r- c-',
          '18 PaymentService#charge shop s2 p300 e0 [] {} t5af7 r- c-',
          '19 PaymentService#refund shop s0 p0 e0 [] {"DEBUG":1} t- r- c-',
          '26 PaymentService#charge shop s0 p0 e0 [] {"INFO":1,"WARN":1} t5af7 r- c-',
          '27 PaymentService#charge shop s0 p0 e2 [e] {} t5af7 rreplay-9 c24:new',
          '41 PaymentService#refund shop s1 p50 e0 [] {} t5af7 r- c-',
          '48 PaymentService#sync shop s1 p20 e0 [] {} t5af7 r- c-',
        ])
      await store.codeLines({ ...range, file: 'payment_service' }).should.eql([])
      await store.codeLines({ ...range, file: PAY, release: '2026.12.4' }).should.eql([])
      await store
        .codeLines({ ...range, file: 'web/src/checkout.ts' })
        .should.eql(['88 placeOrder web s1 p900 e1 [9] {} t6af7 r- c-'])
    })

    it('finds log records by span, code file and code line', async () => {
      await store
        .logs('code', { ...range, spanId: 'b000000000000002', limit: 50 })
        .should.eql([
          'ERROR PaymentDeclined: card_declined',
          'ERROR PaymentDeclined: card_declined',
          'WARN Card declined',
        ])
      await store
        .logs('code', { ...range, codeFile: PAY, codeLine: 26, limit: 50 })
        .should.eql(['INFO Charging', 'WARN Card declined'])
      await store
        .logs('code', { ...range, codeFile: 'services/payment_service.rb', limit: 50 })
        .should.eql([
          'ERROR PaymentDeclined: card_declined',
          'ERROR PaymentDeclined: card_declined',
          'DEBUG Refund check',
          'INFO Charging',
          'WARN Card declined',
        ])
      await store
        .logs('code', { ...range, codeFile: 'web/src/checkout.ts', codeLine: 27, limit: 50 })
        .should.eql([])
    })

    it('counts the traces of a search for the facets', async () => {
      const limit = 1
      await store
        .traceFacets({ ...range, limit })
        .should.equal(
          'services shop:1,web:1 ok1 error1 releases 1.2:1,2026.12.4:1 d420,900 p420/900/900',
        )
      await store
        .traceFacets({ ...range, errors: true, limit })
        .should.equal('services shop:1 ok0 error1 releases 1.2:1 d420 p420/420/420')
      await store
        .traceFacets({ ...range, service: 'web', limit })
        .should.equal('services web:1 ok1 error0 releases 2026.12.4:1 d900 p900/900/900')
      await store
        .traceFacets({ ...range, name: 'nope', limit })
        .should.equal('services  ok0 error0 releases  d p0/0/0')
      await store
        .traceFacets({ ...range, release: '1.2', limit })
        .should.equal('services shop:1 ok0 error1 releases 1.2:1 d420 p420/420/420')
      await store
        .traceFacets({ ...range, maxDurationNs: 420_000_000, limit })
        .should.equal('services shop:1 ok0 error1 releases 1.2:1 d420 p420/420/420')
      await store
        .traceFacets({ ...range, maxDurationNs: 419_000_000, limit })
        .should.equal('services  ok0 error0 releases  d p0/0/0')
    })

    it('counts the traces of a release or a duration range for the facets', async () => {
      const limit = 1
      await store
        .traceFacets({ ...range, limit }, 'traces')
        .should.equal(
          'services api:2,db:2 ok1 error1 releases 2.0:1,2.1:1,9.1:2 d300,1200 p300/1200/1200',
        )
      // A release is a release of a span of the trace, not of the span that matches.
      await store
        .traceFacets({ ...range, service: 'db', release: '2.0', limit }, 'traces')
        .should.equal('services api:1,db:1 ok0 error1 releases 2.0:1,9.1:1 d300 p300/300/300')
      await store
        .traceFacets(
          { ...range, minDurationNs: 200_000_000, maxDurationNs: 1_000_000_000, limit },
          'traces',
        )
        .should.equal('services api:1,db:1 ok0 error1 releases 2.0:1,9.1:1 d300 p300/300/300')
      await store
        .traceFacets({ ...range, release: '3.0', limit }, 'traces')
        .should.equal('services  ok0 error0 releases  d p0/0/0')
    })

    it('counts the traces of a search by hour, with the traces that have an error span', async () => {
      const limit = 1
      await store.traceHours({ ...range, limit }, 'traces').should.eql([`${at(10)} 2 1`])
      await store
        .traceHours({ ...range, service: 'db', release: '2.0', limit }, 'traces')
        .should.eql([`${at(10)} 1 1`])
      await store.traceHours({ ...range, release: '3.0', limit }, 'traces').should.eql([])
      // A range of more than 7 days gives no hours (NFR-2).
      await store
        .traceHours({ from: at(10 - 7 * 24 - 1), to: at(12), limit }, 'traces')
        .should.eql([])
    })

    it('gives the units of an experiment: the first variation, the metric after and before', async () => {
      await store
        .units('sum', range)
        .should.eql([
          'anon-c treatment 7 0',
          'user:a control 10 5',
          'user:b treatment 50 0',
          'user:d control 0 0',
        ])
      await store
        .units('count', range)
        .should.eql([
          'anon-c treatment 1 0',
          'user:a control 1 1',
          'user:b treatment 2 0',
          'user:d control 0 0',
        ])
      await store
        .units('conversion', range)
        .should.eql([
          'anon-c treatment 1 0',
          'user:a control 1 1',
          'user:b treatment 1 0',
          'user:d control 0 0',
        ])
    })

    it('counts the exposures of each flag by hour', async () => {
      await store.exposureCounts(range).should.eql([`checkout ${at(10)} 5`, `search ${at(11)} 1`])
      await store
        .exposureCounts({ from: at(10, 5), to: at(12) })
        .should.eql([`checkout ${at(10)} 1`, `search ${at(11)} 1`])
      await store.exposureCounts({ from: at(12), to: at(13) }).should.eql([])
    })

    it('counts the users of each event name, and null for a name with no identity', async () => {
      await store
        .eventUsers('experiment', range)
        .should.eql(['feature_flag.evaluation 5', 'page.viewed -', 'purchase 3'])
      await store
        .eventUsers('experiment', { from: at(10, 6), to: at(12) })
        .should.eql(['feature_flag.evaluation 2', 'purchase 2'])
      await store.eventUsers('staging', range).should.eql([])
    })

    it('counts only the units with a first exposure in the range', async () => {
      await store
        .units('count', { from: at(10, 1), to: at(12) })
        .should.eql(['anon-c treatment 1 0', 'user:b treatment 2 0', 'user:d control 0 0'])
    })

    // These change the data, so they come last.
    it('groups the error records into issues by fingerprint, with their releases', async () => {
      await store
        .issues(range)
        .should.eql([
          'a TypeError No user 2 3 10:00:00-10:02:00 1.0@10:00:00-10:01:00,1.1@10:02:00-10:02:00',
          'b RangeError Bad page 2 10:00:30-10:01:30 1.1@10:00:30-10:00:30',
        ])
      await store
        .issues({ from: at(10, 1), to: at(10, 2) })
        .should.eql([
          'b RangeError Bad page 1 10:01:30-10:01:30 ',
          'a TypeError No user 1 1 10:01:00-10:01:00 1.0@10:01:00-10:01:00',
        ])
    })

    it('counts the users of each issue, and null for an issue with no identity', async () => {
      await store.issueUsers(range).should.eql(['a 2', 'b -'])
      await store.issueUsers({ from: at(10, 2), to: at(11) }).should.eql(['a 1'])
    })

    it('counts the error records of each issue by hour', async () => {
      await store.issueHours(range).should.eql([`a ${at(10)} 3`, `b ${at(10)} 2`])
      await store
        .issueHours({ from: at(10, 1), to: at(10, 2) })
        .should.eql([`a ${at(10)} 1`, `b ${at(10)} 1`])
      await store.issueHours({ from: at(11), to: at(12) }).should.eql([])
    })

    it('counts the error records of an issue by browser, with no record that has no browser', async () => {
      await store.issueBrowsers('a'.repeat(64), range).should.eql(['Safari 18 2', 'Chrome 131 1'])
      await store
        .issueBrowsers('a'.repeat(64), { from: at(10, 2), to: at(11) })
        .should.eql(['Chrome 131 1'])
      await store.issueBrowsers('b'.repeat(64), range).should.eql([])
    })

    it('gives the error records of an issue, newest first', async () => {
      await store
        .issueEvents('a'.repeat(64), range, 2)
        .should.eql([
          '10:02:00 1.1 No user 2 1af7651916cd43dd8448eb211c80319c',
          '10:01:00 1.0 No user 1 1af7651916cd43dd8448eb211c80319c',
        ])
      await store.issueEvents('c'.repeat(64), range, 10).should.eql([])
    })

    it('keeps the source maps of each release, and replaces a map of the same file', async () => {
      await store.putSourceMap('1.0', 'assets/app.js', '{"v":0}', '2026-12-01T10:00:00.000Z')
      await store.putSourceMap('1.1', 'assets/app.js', '{"v":1}', '2026-12-02T10:00:00.000Z')
      await store.putSourceMap('1.1', 'assets/vendor.js', '{"v":2}', '2026-12-02T10:00:01.000Z')
      await store.putSourceMap('1.1', 'assets/app.js', '{"v":3}', '2026-12-02T10:00:02.000Z')
      await store
        .sourceMaps('1.1')
        .should.eql(['assets/app.js {"v":3}', 'assets/vendor.js {"v":2}'])
      await store
        .sourceMapReleases()
        .should.eql([
          '1.1 assets/app.js,assets/vendor.js 2026-12-02T10:00:02.000Z',
          '1.0 assets/app.js 2026-12-01T10:00:00.000Z',
        ])
    })

    it('finds the traces with a span that matches the search', async () => {
      const limit = 10
      await store
        .searchTraces('production', { ...range, limit })
        .should.eql(['0af7 POST /checkout shop 2 1 250'])
      await store
        .searchTraces('production', { ...range, name: 'select', limit })
        .should.eql(['0af7 POST /checkout shop 2 1 250'])
      await store
        .searchTraces('production', { ...range, errors: true, service: `${run}-shop`, limit })
        .should.eql(['0af7 POST /checkout shop 2 1 250'])
      await store
        .searchTraces('production', { ...range, minDurationNs: 300_000_000, limit })
        .should.eql([])
      await store.searchTraces('production', { ...range, service: 'other', limit }).should.eql([])
      await store
        .searchTraces('ai', { ...range, name: 'CHAT', limit })
        .should.eql(['3af7 POST /chat shop 4 2 900'])
    })

    it('finds the traces of a release and a duration range, newest first', async () => {
      const limit = 10
      await store
        .searchTraces('traces', { ...range, limit })
        .should.eql(['8af7 GET /home api 2 0 1200', '7af7 GET /cart api 3 1 300'])
      await store
        .searchTraces('traces', { ...range, release: '2.0', limit })
        .should.eql(['7af7 GET /cart api 3 1 300'])
      await store
        .searchTraces('traces', { ...range, release: '9.1', limit: 1 })
        .should.eql(['8af7 GET /home api 2 0 1200'])
      // A release is a release of a span of the trace, not of the span that matches.
      await store
        .searchTraces('traces', { ...range, service: `${run}-db`, release: '2.1', limit })
        .should.eql(['8af7 GET /home api 2 0 1200'])
      await store.searchTraces('traces', { ...range, release: '3.0', limit }).should.eql([])
      // The longest span of the trace is 300 ms or longer, and the trace is 1 s or shorter.
      await store
        .searchTraces('traces', { ...range, minDurationNs: 300_000_000, maxDurationNs: 1e9, limit })
        .should.eql(['7af7 GET /cart api 3 1 300'])
      // The limit applies after the duration filter.
      await store
        .searchTraces('traces', { ...range, maxDurationNs: 300_000_000, limit: 1 })
        .should.eql(['7af7 GET /cart api 3 1 300'])
      await store
        .searchTraces('traces', { ...range, maxDurationNs: 299_000_000, limit })
        .should.eql([])
    })

    it('gives the time of each service of a trace: the sum of its span durations', async () => {
      await store
        .traceServices('traces', { ...range, limit: 10 })
        .should.eql(['8af7 s2 api:1200,db:300', '7af7 s2 api:400,db:100'])
      await store
        .traceServices('code', { ...range, limit: 10 })
        .should.eql(['6af7 s1 web:900', '5af7 s1 shop:885'])
      await store
        .traceServices('production', { ...range, limit: 10 })
        .should.eql(['0af7 s1 shop:270'])
    })

    it('sums the AI spans for each provider and model', async () => {
      await store
        .aiUsage(range)
        .should.eql([
          'openai gpt-4o-2024-08-06 2 1 170 30 0.00080 350',
          'openai text-embedding-3-small 1 0 8 0 0.00001 50',
        ])
      await store.aiUsage({ from: at(11), to: at(12) }).should.eql([])
    })

    it('keeps the replay chunks apart from the events, and gives each replay in order', async () => {
      await store.eventCounts('replay', { ...range, interval: 'day' }).should.eql([])
      await store
        .replays(range)
        .should.eql([
          'r2 10:01:00-10:01:00 1 - - anon-9',
          'r4 10:00:20-10:00:30 2 s1 user:7 -',
          'r1 10:00:00-10:00:10 3 s1 user:7 -',
        ])
      await store.replayChunks('r1').should.eql(['0 0', '1 1', '2 2'])
      await store.replayChunks('nope').should.eql([])
    })

    it('sums the summary attributes of the chunks of each replay', async () => {
      await store
        .replaySummaries(range)
        .should.eql([
          'r2 p0 - - e0 f0 r0 d0 c0 a0 2026.12.4',
          'r4 p2 https://shop.example/checkout Chrome 131 · macOS e1 f1 r0 d1 c2 a4500 2026.12.4',
          'r1 p1 https://shop.example/products/oak-desk Chrome 131 · macOS e0 f0 r1 d0 c0 a6000 2026.12.4',
        ])
    })

    it('filters the replays by signal, text and duration, and counts all of them', async () => {
      const ids = (query: Partial<ReplayQuery>) => store.replayIds({ ...range, ...query })
      await ids({ signals: ['error'] }).should.eql(['r4'])
      await ids({ signals: ['failed'] }).should.eql(['r4'])
      await ids({ signals: ['rage'] }).should.eql(['r1'])
      await ids({ signals: ['error', 'dead'] }).should.eql(['r4'])
      await ids({ signals: ['error', 'rage'] }).should.eql([])
      await ids({ q: 'oak-desk' }).should.eql(['r1'])
      await ids({ q: 'ANON-9' }).should.eql(['r2'])
      await ids({ q: 'r4' }).should.eql(['r4'])
      await ids({ q: 'user:7' }).should.eql(['r4', 'r1'])
      await ids({ minDurationMs: 10_000 }).should.eql(['r4', 'r1'])
      await ids({ minDurationMs: 10_001 }).should.eql([])
      await store.replayTotal({ ...range, signals: ['error'] }).should.equal(3)
      await store.replaySessions({ ...range, signals: ['error'] }).should.equal(2)
    })

    it('gives the metadata of a replay with the page loads of its session', async () => {
      await store
        .replayMeta('r4')
        .should.equal(
          's1 p2 [1:r1:https://shop.example/products/oak-desk 2:r4:https://shop.example/checkout] user:7 Chrome 131 · macOS 2026.12.4',
        )
      await store.replayMeta('r2').should.equal('- p0 [] - - 2026.12.4')
      await store.replayMeta('nope').should.equal('none')
    })

    it('gives the error records of a replay in a time range', async () => {
      await store
        .replayErrors('r4', range)
        .should.eql(['10:00:25 CardError Your card was declined.', '10:02:30 TypeError Later'])
      await store
        .replayErrors('r4', { from: at(9, 59), to: at(10, 1) })
        .should.eql(['10:00:25 CardError Your card was declined.'])
      await store.replayErrors('r1', range).should.eql([])
    })

    it('gives the ids of the kept traces of a replay in a time range', async () => {
      await store.replayTraces('r4', range).should.eql(['eaf7651916cd43dd8448eb211c80319c'])
      await store.replayTraces('r1', range).should.eql([])
      await store.replayTraces('r4', { from: at(11), to: at(12) }).should.eql([])
    })

    it('deletes the replays of a person', async () => {
      await store.deleteSubject('replay', 'user:7')
      await store.replays(range).should.eql(['r2 10:01:00-10:01:00 1 - - anon-9'])
      await store.replayMeta('r4').should.equal('none')
    })

    it('gives the alert metrics: the errors, the p95 latency and the p75 of a vital', async () => {
      await store.alertMetric('errors', range, { kind: 'errors' }).should.equal(5)
      await store.alertMetric('production', range, { kind: 'errors' }).should.equal(0)
      await store.alertMetric('production', range, { kind: 'latency' }).should.equal(250)
      await store
        .alertMetric('production', range, { kind: 'latency', span: 'SELECT orders' })
        .should.equal(20)
      await store
        .alertMetric('production', range, { kind: 'latency', span: 'nope' })
        .should.equal(null)
      await store.alertMetric('vitals', range, { kind: 'vital', name: 'LCP' }).should.equal(2500)
      await store.alertMetric('vitals', range, { kind: 'vital', name: 'CLS' }).should.equal(0.1)
      await store.alertMetric('vitals', range, { kind: 'vital', name: 'INP' }).should.equal(null)
    })

    it('exports the events, the consent choices and the aliases of a person', async () => {
      await store.recordFor('production', 'user:1', 'anon-1')
      await store.exportOf('production', 'user:1').should.eql({
        ids: ['anon-1', 'user:1'],
        events: ['checkout.completed', 'cart.viewed'],
        consent: ['user:1 v1 {"analytics":true}'],
        aliases: ['anon-1 user:1'],
      })
      await store.exportOf('development', 'user:1').should.eql({
        ids: ['user:1'],
        events: [],
        consent: [],
        aliases: [],
      })
    })

    it('deletes all that it keeps about a person', async () => {
      await store.deleteSubject('production', 'user:1')
      await store.exportOf('production', 'user:1').should.eql({
        ids: ['user:1'],
        events: [],
        consent: [],
        aliases: [],
      })
      await store
        .eventCounts('production', { ...range, interval: 'day' })
        .should.eql([`${at(0)} checkout.completed 2`])
    })
  })
}
