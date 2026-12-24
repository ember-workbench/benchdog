import type { AlertRule, ObserveConfig, ObserveStore } from '@benchdog-ts/core'
import { describe, expect, it } from 'vitest'

import { alertLines } from '../src/alert-lines.js'

const TO = new Date('2026-12-02T12:00:00Z')

const group = (fingerprint: string, firstSeen: string, lastSeen = firstSeen) => ({
  fingerprint,
  type: 'TypeError',
  message: `m-${fingerprint}`,
  firstSeen,
  lastSeen,
  releases: [],
})

interface Fake {
  groups?: ReturnType<typeof group>[]
  metrics?: Record<string, number | null>
}

const storeOf = ({ groups = [], metrics = {} }: Fake) => {
  const asked: unknown[] = []
  const observe = {
    issues: async (_env: string, range: unknown) => (asked.push(range), groups),
    alertMetric: async (_env: string, range: unknown, metric: { kind: string }) => {
      asked.push({ range, metric })
      return metrics[metric.kind] ?? null
    },
  } as unknown as ObserveStore
  return { observe, asked }
}

const config = (extra: Partial<ObserveConfig> = {}) =>
  ({ issues: [], experiments: [], ...extra }) as unknown as ObserveConfig

const rule = (conditions: AlertRule['conditions'], windowMinutes = 60): AlertRule => ({
  id: 'r',
  name: 'R',
  conditions,
  windowMinutes,
  channels: [],
  enabled: true,
})

const run = (fake: Fake, conditions: AlertRule['conditions'], cfg = config()) => {
  const { observe, asked } = storeOf(fake)
  return alertLines(observe, { env: 'production', config: cfg, rule: rule(conditions) }, TO).then(
    lines => ({ lines, asked }),
  )
}

describe('alertLines', () => {
  it('lists the new issues of the window only, and reads 14 days of issues', async () => {
    const { lines, asked } = await run(
      {
        groups: [
          group('old', '2026-12-02T10:59:59Z'),
          group('edge', '2026-12-02T11:00:00Z'),
          group('new', '2026-12-02T11:30:00Z'),
        ],
      },
      [{ kind: 'issue.new' }],
    )
    expect(lines).toEqual([
      { signal: 'issue.new:edge', message: 'New issue: TypeError: m-edge' },
      { signal: 'issue.new:new', message: 'New issue: TypeError: m-new' },
    ])
    expect(asked).toEqual([{ from: '2026-11-18T12:00:00.000Z', to: '2026-12-02T12:00:00.000Z' }])
  })

  it('lists the issues that regressed, with the status of the config', async () => {
    const cfg = config({
      issues: [
        { fingerprint: 'a', state: 'resolved', at: '2026-12-01T00:00:00Z' },
        { fingerprint: 'b', state: 'resolved', at: '2026-12-02T00:00:00Z' },
        { fingerprint: 'c', state: 'ignored', at: '2026-12-01T00:00:00Z' },
      ] as ObserveConfig['issues'],
    })
    const { lines } = await run(
      {
        groups: [
          group('a', '2026-11-20T00:00:00Z', '2026-12-01T12:00:00Z'),
          group('b', '2026-11-20T00:00:00Z', '2026-12-01T12:00:00Z'),
          group('c', '2026-11-20T00:00:00Z', '2026-12-01T12:00:00Z'),
          group('d', '2026-11-20T00:00:00Z', '2026-12-01T12:00:00Z'),
        ],
      },
      [{ kind: 'issue.regressed' }],
      cfg,
    )
    expect(lines).toEqual([
      { signal: 'issue.regressed:a', message: 'The issue regressed: TypeError: m-a' },
    ])
  })

  it('fires errors only above the threshold, and treats no metric as zero', async () => {
    const above = await run({ metrics: { errors: 3 } }, [{ kind: 'errors', threshold: 2 }])
    expect(above.lines).toEqual([{ signal: 'errors', message: '3 errors in 60 min (more than 2)' }])
    expect(above.asked).toEqual([
      {
        range: { from: '2026-12-02T11:00:00.000Z', to: '2026-12-02T12:00:00.000Z' },
        metric: { kind: 'errors' },
      },
    ])
    expect(
      (await run({ metrics: { errors: 2 } }, [{ kind: 'errors', threshold: 2 }])).lines,
    ).toEqual([])
    expect((await run({}, [{ kind: 'errors', threshold: 0 }])).lines).toEqual([])
  })

  it('fires latency above the threshold, with or without a span', async () => {
    const all = await run({ metrics: { latency: 900 } }, [{ kind: 'latency', thresholdMs: 800 }])
    expect(all.lines).toEqual([
      { signal: 'latency', message: 'p95 is 900 ms in 60 min (above 800 ms)' },
    ])
    expect(all.asked).toEqual([expect.objectContaining({ metric: { kind: 'latency' } })])
    const span = await run({ metrics: { latency: 900 } }, [
      { kind: 'latency', span: 'GET /cart', thresholdMs: 800 },
    ])
    expect(span.lines).toEqual([
      {
        signal: 'latency:GET /cart',
        message: 'p95 of GET /cart is 900 ms in 60 min (above 800 ms)',
      },
    ])
    expect(span.asked).toEqual([
      expect.objectContaining({ metric: { kind: 'latency', span: 'GET /cart' } }),
    ])
    expect(
      (await run({ metrics: { latency: 800 } }, [{ kind: 'latency', thresholdMs: 800 }])).lines,
    ).toEqual([])
    expect((await run({}, [{ kind: 'latency', thresholdMs: 0 }])).lines).toEqual([])
  })

  it('fires a web vital above the threshold', async () => {
    const hit = await run({ metrics: { vital: 3000 } }, [
      { kind: 'vital', name: 'LCP', threshold: 2500 },
    ])
    expect(hit.lines).toEqual([
      { signal: 'vital:LCP', message: 'p75 LCP is 3000 in 60 min (above 2500)' },
    ])
    expect(hit.asked).toEqual([expect.objectContaining({ metric: { kind: 'vital', name: 'LCP' } })])
    expect(
      (await run({ metrics: { vital: 2500 } }, [{ kind: 'vital', name: 'LCP', threshold: 2500 }]))
        .lines,
    ).toEqual([])
    expect((await run({}, [{ kind: 'vital', name: 'CLS', threshold: 0 }])).lines).toEqual([])
  })

  it('lists the experiments that a guardrail stopped', async () => {
    const cfg = config({
      experiments: [
        { key: 'a', status: 'stopped', stoppedReason: 'The guardrail "x" is harmful' },
        { key: 'b', status: 'stopped', stoppedReason: 'A person stopped it' },
        { key: 'c', status: 'running', stoppedReason: 'The guardrail "y" is harmful' },
        { key: 'd', status: 'stopped' },
      ] as unknown as ObserveConfig['experiments'],
    })
    const { lines } = await run({}, [{ kind: 'guardrail' }], cfg)
    expect(lines).toEqual([
      {
        signal: 'guardrail:a',
        message: 'The experiment a stopped: The guardrail "x" is harmful',
      },
    ])
  })

  it('keeps the order of the conditions', async () => {
    const { lines } = await run(
      { groups: [group('n', '2026-12-02T11:30:00Z')], metrics: { errors: 5 } },
      [{ kind: 'errors', threshold: 1 }, { kind: 'issue.new' }],
    )
    expect(lines.map(l => l.signal)).toEqual(['errors', 'issue.new:n'])
  })
})
