import '@harnessed-ts/should/register'

import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'
import { describe, expect, it, vi } from 'vitest'

import { createExposureLogger, createTracker, otlpHttpSender } from '../src/index.js'
import type {
  EventRecord,
  EventsFile,
  ObserveRules,
  Tracker,
  TrackerOptions,
} from '../src/index.js'

const SCHEMA: EventsFile = {
  events: {
    'checkout.completed': {
      properties: { order_id: { type: 'string' }, total: { type: 'number' } },
      required: ['order_id'],
    },
  },
}

/** A tracker with a sender that keeps the records, as a harness. */
class TrackerHarness extends ComponentHarness {
  static create(options: Partial<TrackerOptions> = {}): TrackerHarness {
    const harness = new TrackerHarness({ driver: 'none' })
    harness.tracker = createTracker({
      send: record => {
        harness.sent.push(record)
      },
      clock: () => Date.parse('2026-12-03T10:00:00Z'),
      ...options,
    })
    return harness
  }

  tracker!: Tracker
  sent: EventRecord[] = []

  async track(name: string, properties?: Record<string, unknown>): Promise<string> {
    return this.tracker.track(name, properties)
  }

  /** Each sent record as `<name> <key>=<value JSON>...`. */
  async sentRecords(): Promise<string[]> {
    return this.sent.map(r =>
      [
        r.eventName,
        ...r.attributes.map(a => `${a.key}=${JSON.stringify(Object.values(a.value)[0])}`),
      ].join(' '),
    )
  }

  async firstTime(): Promise<string> {
    return this.sent[0]?.timeUnixNano ?? ''
  }

  /** Sends a record with {@link otlpHttpSender}, and gives each request that it posts. */
  async postsOf(record: EventRecord): Promise<{ url: string; body: unknown }[]> {
    const posts: { url: string; body: unknown }[] = []
    const send = otlpHttpSender({
      endpoint: 'https://otel.example/',
      resource: { 'service.name': 'shop', 'deployment.environment.name': 'production' },
      fetch: async (url, init) => {
        posts.push({ url: String(url), body: JSON.parse(String(init?.body)) })
        return new Response('{}')
      },
    })
    await send(record)
    return posts
  }

  async rejects(): Promise<Record<string, number>> {
    return this.tracker.rejects()
  }
}
Harness({ host: testId('benchdog-tracker') as Selector })(
  TrackerHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)

describe('createTracker', () => {
  it('sends an event record with the identity', async () => {
    const t = TrackerHarness.create({
      identity: () => ({ actor: 'user:1', anonymousId: null, session: 's-1' }),
    })
    await t.track('checkout.completed', { order_id: 'o-1', total: 9.5 }).should.equal('sent')
    await t
      .sentRecords()
      .should.eql(['checkout.completed order_id="o-1" session.id="s-1" total=9.5 user.id="user:1"'])
    await t.firstTime().should.equal('1796292000000000000')
  })

  it('checks the event against the schema, and counts the rejects by reason', async () => {
    const t = TrackerHarness.create({ schema: SCHEMA })
    await t.track('checkout.completed', { total: 1 }).should.equal('rejected')
    await t.track('checkout.started').should.equal('rejected')
    await t.track('checkout.started').should.equal('rejected')
    await t.sentRecords().should.eql([])
    await t.rejects().should.eql({
      'checkout.completed REQUIRED /order_id': 1,
      'checkout.started UNKNOWN_EVENT ': 2,
    })
  })

  it('drops an event without analytics consent, and does not count it', async () => {
    let analytics = false
    const t = TrackerHarness.create({
      schema: SCHEMA,
      consent: () => ({ choice: { analytics }, gpc: false }),
    })
    await t.track('checkout.completed', { order_id: 'o-1' }).should.equal('dropped')
    await t.track('checkout.started').should.equal('dropped')
    await t.rejects().should.eql({})
    analytics = true
    await t.track('checkout.completed', { order_id: 'o-1' }).should.equal('sent')
  })

  it('sends any event with no schema', async () => {
    const t = TrackerHarness.create()
    await t.track('anything', { a: 1 }).should.equal('sent')
    await t.sentRecords().should.eql(['anything a="1"'])
  })

  it('redacts the properties, but not the identity', async () => {
    const rules: ObserveRules = {
      redact: [
        { id: 'k', keys: ['user.id', 'email'], action: 'drop' },
        { id: 'v', detect: ['email'], action: 'mask' },
      ],
    }
    const t = TrackerHarness.create({
      rules,
      identity: () => ({ actor: 'user:1', anonymousId: null, session: null }),
    })
    await t.track('signup', { email: 'a@b.co', note: 'mail a@b.co' }).should.equal('sent')
    await t.sentRecords().should.eql(['signup note="mail [REDACTED]" user.id="user:1"'])
  })
})

describe('otlpHttpSender', () => {
  it('posts an OTLP logs request with the resource', async () => {
    const record: EventRecord = { timeUnixNano: '1', eventName: 'e', attributes: [] }
    await TrackerHarness.create()
      .postsOf(record)
      .should.eql([
        {
          url: 'https://otel.example/v1/logs',
          body: {
            resourceLogs: [
              {
                resource: {
                  attributes: [
                    { key: 'deployment.environment.name', value: { stringValue: 'production' } },
                    { key: 'service.name', value: { stringValue: 'shop' } },
                  ],
                },
                scopeLogs: [{ scope: { name: 'benchdog' }, logRecords: [record] }],
              },
            ],
          },
        },
      ])
  })
})

/** An exposure logger with a tracker that keeps the records, as a harness. */
class ExposureHarness extends ComponentHarness {
  static create(
    actor: string | null = 'user:1',
    maxKeys?: number,
    anonymousId: string | null = null,
  ): ExposureHarness {
    const harness = new ExposureHarness({ driver: 'none' })
    const identity = () => ({ actor, anonymousId, session: 's-1' })
    const tracker = createTracker({
      send: r => void harness.sent.push(r),
      clock: () => 0,
      identity,
    })
    harness.expose = createExposureLogger({ tracker, identity, ...(maxKeys ? { maxKeys } : {}) })
    return harness
  }

  sent: EventRecord[] = []
  expose!: (flag: string, variation: string | null) => void

  /** Logs each evaluation, and gives each sent record as `<event> <flag> <variant> <actor or anonymous id>`. */
  async log(evaluations: [string, string | null][]): Promise<string[]> {
    for (const [flag, variation] of evaluations) this.expose(flag, variation)
    await Promise.resolve()
    return this.sent.map(r => {
      const a = Object.fromEntries(r.attributes.map(x => [x.key, Object.values(x.value)[0]]))
      return `${r.eventName} ${String(a['feature_flag.key'])} ${String(a['feature_flag.result.variant'])} ${String(a['user.id'] ?? a['benchdog.anonymous_id'])}`
    })
  }
}
Harness({ host: testId('benchdog-exposure') as Selector })(
  ExposureHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)

describe('createExposureLogger (OBSERVE.md section 2)', () => {
  it('does not leave an unhandled rejection when the send fails', async () => {
    const unhandled = vi.fn()
    const listeners = process.listeners('unhandledRejection')
    process.removeAllListeners('unhandledRejection')
    process.on('unhandledRejection', unhandled)
    try {
      const tracker = createTracker({ send: async () => Promise.reject(new Error('down')) })
      const identity = () => ({ actor: 'user:1', anonymousId: null, session: null })
      createExposureLogger({ tracker, identity })('checkout', 'blue')
      await new Promise(resolve => setTimeout(resolve, 5))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.removeAllListeners('unhandledRejection')
      for (const listener of listeners) process.on('unhandledRejection', listener)
    }
  })

  it('logs one exposure for each actor, flag and session', async () => {
    await ExposureHarness.create()
      .log([
        ['checkout', 'blue'],
        ['checkout', 'blue'],
        ['checkout', 'green'],
        ['search', 'on'],
        ['search', null],
      ])
      .should.eql([
        'feature_flag.evaluation checkout blue user:1',
        'feature_flag.evaluation search on user:1',
      ])
  })

  it('keeps at most maxKeys keys, and forgets the oldest first', async () => {
    await ExposureHarness.create('user:1', 2)
      .log([
        ['a', 'on'],
        ['b', 'on'],
        ['a', 'on'],
        ['c', 'on'],
        ['a', 'on'],
      ])
      .should.eql([
        'feature_flag.evaluation a on user:1',
        'feature_flag.evaluation b on user:1',
        'feature_flag.evaluation c on user:1',
        'feature_flag.evaluation a on user:1',
      ])
  })

  it('uses the anonymous id when there is no actor, and logs nothing with no id', async () => {
    await ExposureHarness.create(null, undefined, 'anon-1')
      .log([
        ['checkout', 'blue'],
        ['checkout', 'blue'],
      ])
      .should.eql(['feature_flag.evaluation checkout blue anon-1'])
    await ExposureHarness.create(null)
      .log([['checkout', 'blue']])
      .should.eql([])
  })
})
