import '@harnessed-ts/should/register'

import { readFileSync } from 'node:fs'

import { describe, it } from 'vitest'

import type {
  ClientPayload,
  ConsentDecision,
  ConsentMode,
  ConsentModeKeys,
  ConsentState,
  EventInput,
  EventRecord,
  EventValidation,
  EventsFile,
  Exposure,
  FlagSet,
  IssueError,
  Json,
  ObserveRules,
  ReplayElement,
} from '../src/index.js'
import { CaptureCoreHarness, CodeCoreHarness, ObserveCoreHarness } from './observe.harness.js'

const spec = new URL('../../../spec/', import.meta.url)
const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, spec), 'utf8')) as T
const vectors = <T>(name: string): T => read<T>(`vectors/observe/${name}`)
const core = ObserveCoreHarness.create()

it('OBSERVE_VERSION matches spec/OBSERVE_VERSION', async () => {
  await core.version().should.equal(readFileSync(new URL('OBSERVE_VERSION', spec), 'utf8').trim())
})

describe('spec/vectors/observe/events.json', () => {
  const doc = vectors<{
    schema: EventsFile
    cases: { name: string; event: string; properties: unknown; expect: EventValidation }[]
  }>('events.json')
  for (const c of doc.cases) {
    it(c.name, async () => {
      await core.validateEvent(doc.schema, c.event, c.properties).should.eql(c.expect)
    })
  }
})

describe('spec/vectors/observe/exposure.json', () => {
  const doc = vectors<{ cases: { name: string; evaluations: Exposure[]; expose: boolean[] }[] }>(
    'exposure.json',
  )
  for (const c of doc.cases) {
    it(c.name, async () => {
      await core.exposeAll(c.evaluations).should.eql(c.expose)
    })
  }
})

describe('spec/vectors/observe/consent.json', () => {
  const doc = vectors<{
    cases: { name: string; state: ConsentState; kind: string; expect: ConsentDecision }[]
  }>('consent.json')
  for (const c of doc.cases) {
    it(c.name, async () => {
      await core.consentDecision(c.state, c.kind).should.equal(c.expect)
    })
  }
})

describe('spec/vectors/observe/redact.json', () => {
  const doc = vectors<{
    cases: {
      name: string
      rules: ObserveRules
      input: Record<string, unknown>
      output?: Record<string, Json>
      error?: true
    }[]
  }>('redact.json')
  for (const c of doc.cases) {
    it(c.name, async () => {
      if (c.output) await core.redact(c.input, c.rules).should.eql(c.output)
      else await core.redactOutcome(c.input, c.rules).should.equal('error')
    })
  }

  it('does not change its input', async () => {
    const input = { password: 'x', note: 'joe@example.com' }
    await core.redact(input, {
      redact: [
        { id: 'k', keys: ['password'], action: 'drop' },
        { id: 'v', detect: ['email'], action: 'mask' },
      ],
    })
    await core.redact(input, {}).should.eql({ password: 'x', note: 'joe@example.com' })
  })
})

describe('spec/vectors/observe/replay.json', () => {
  const doc = vectors<{
    unmask: string[]
    cases: { name: string; path: ReplayElement[]; masked: boolean }[]
  }>('replay.json')
  for (const c of doc.cases) {
    it(c.name, async () => {
      await core.replayMasked(doc.unmask, c.path).should.equal(c.masked)
    })
  }
})

describe('spec/vectors/observe/fingerprint.json', () => {
  const doc = vectors<{
    cases: { name: string; error: IssueError; text: string; fingerprint: string }[]
  }>('fingerprint.json')
  for (const c of doc.cases) {
    it(c.name, async () => {
      await core.fingerprintText(c.error).should.equal(c.text)
      await core.fingerprint(c.error).should.equal(c.fingerprint)
    })
  }
})

describe('spec/vectors/observe/payload.json', () => {
  const doc = vectors<{
    flagSet: FlagSet
    now: string
    cases: {
      name: string
      context: { actor: { id: string } }
      rules?: ObserveRules
      expect: ClientPayload
    }[]
  }>('payload.json')
  for (const c of doc.cases) {
    it(c.name, async () => {
      await core.clientPayload(doc.flagSet, c.context, doc.now, c.rules).should.eql(c.expect)
    })
  }
})

describe('spec/schema and the observe vectors', () => {
  it('events.json has a valid events file', async () => {
    await core
      .schemaErrors('events', vectors<{ schema: unknown }>('events.json').schema)
      .should.equal('')
  })

  it('each rule set in redact.json is valid', async () => {
    for (const c of vectors<{ cases: { rules: unknown }[] }>('redact.json').cases) {
      await core.schemaErrors('observe-rules', c.rules).should.equal('')
    }
  })

  it('each payload in payload.json is a valid client payload', async () => {
    for (const c of vectors<{ cases: { expect: unknown }[] }>('payload.json').cases) {
      await core.schemaErrors('client-payload', c.expect).should.equal('')
    }
  })

  it('the rules schema refuses a rule with two matchers', async () => {
    const rules = { redact: [{ id: 'r', keys: ['a'], pattern: 'b', action: 'drop' }] }
    await core.schemaErrors('observe-rules', rules).should.not.equal('')
  })

  it('the rules schema takes capture rules', async () => {
    const rules = {
      capture: {
        console: ['log', 'error'],
        networkAllow: ['https://shop.example/orders'],
        headers: ['content-type'],
        bodies: true,
      },
    }
    await core.schemaErrors('observe-rules', rules).should.equal('')
  })

  it('the rules schema refuses an unknown console level', async () => {
    await core
      .schemaErrors('observe-rules', { capture: { console: ['trace'] } })
      .should.not.equal('')
  })

  it('each vector file has unique case names', async () => {
    await core.duplicateCaseNames().should.eql([])
  })
})

describe('spec/vectors/observe/track.json', () => {
  const doc = vectors<{ cases: { name: string; event: EventInput; expect: EventRecord }[] }>(
    'track.json',
  )
  for (const c of doc.cases) {
    it(c.name, async () => {
      await core.eventRecord(c.event).should.eql(c.expect)
    })
  }
})

describe('spec/vectors/observe/consent-mode.json', () => {
  const doc = vectors<{
    initial: { name: string; mode: ConsentMode; gpc: boolean; expect: ConsentState }[]
    cases: { name: string; state: ConsentState; expect: ConsentModeKeys }[]
  }>('consent-mode.json')
  for (const c of doc.initial) {
    it(`initialConsent: ${c.name}`, async () => {
      await core.initialConsent(c.mode, c.gpc).should.eql(c.expect)
    })
  }
  for (const c of doc.cases) {
    it(`consentMode: ${c.name}`, async () => {
      await core.consentMode(c.state).should.eql(c.expect)
    })
  }
})

describe('spec/vectors/observe/capture.json', () => {
  const capture = CaptureCoreHarness.create()
  const doc = vectors<{ cases: { name: string; fn: string; args: unknown[]; expect: unknown }[] }>(
    'capture.json',
  )
  for (const c of doc.cases) {
    it(c.name, async () => {
      await capture.call(c.fn, c.args).should.eql(c.expect)
    })
  }
})

describe('spec/vectors/observe/user-agent.json', () => {
  const doc = vectors<{
    cases: { name: string; userAgent: string; expect: Record<string, string> }[]
  }>('user-agent.json')
  for (const c of doc.cases) {
    it(c.name, async () => {
      await core.browserAttributes(c.userAgent).should.eql(c.expect)
    })
  }
})

describe('spec/vectors/observe/code.json', () => {
  const code = CodeCoreHarness.create()
  const doc = vectors<{ cases: { name: string; fn: string; args: unknown[]; expect: unknown }[] }>(
    'code.json',
  )
  for (const c of doc.cases) {
    it(`${c.fn}: ${c.name}`, async () => {
      await code.call(c.fn, c.args).should.eql(c.expect)
    })
  }
})

// The stores index the code of each record with these (schema 007). They are not in the vectors:
// only the TypeScript server reads the stored frames.
describe('the code of a stored record', () => {
  const code = CodeCoreHarness.create()
  const frames = JSON.stringify([
    {
      function: 'call',
      file: '/usr/lib/ruby/gems/3.3.0/gems/stripe-12/lib/x.rb',
      line: 9,
      inApp: false,
    },
    {
      function: 'PaymentService#charge',
      file: 'app/services/payment_service.rb',
      line: 27,
      inApp: true,
      context: { start: 24, hit: 27, lines: ['a', 'b', 'c', 'd', 'e'] },
    },
  ])

  it('reads the frames of benchdog.frames, and drops the values that are not valid', async () => {
    await code
      .call('readFrames', [
        JSON.stringify([
          { function: 'f', file: 'app/a.rb', line: 3, column: 2, inApp: true },
          { file: 'node_modules/x/y.js', line: 'nine', context: { start: 1 } },
          'not a frame',
          { function: 7, module: 'app.views', line: 0 },
        ]),
      ])
      .should.eql([
        { function: 'f', file: 'app/a.rb', line: 3, column: 2, inApp: true },
        { file: 'node_modules/x/y.js', inApp: false },
        { module: 'app.views', inApp: false },
      ])
    await code
      .call('readFrames', [
        JSON.stringify([
          { file: 'app/a.rb', inApp: true, context: { start: 2, hit: 3, lines: ['a', 'b'], x: 1 } },
        ]),
      ])
      .should.eql([
        { file: 'app/a.rb', inApp: true, context: { start: 2, hit: 3, lines: ['a', 'b'] } },
      ])
    await code.call('readFrames', ['not json']).should.eql([])
    await code.call('readFrames', ['{"file":"a.rb"}']).should.eql([])
    await code.call('readFrames', [undefined]).should.eql([])
  })

  it('gives the code origin of the attributes first, then the first in-app frame', async () => {
    await code
      .call('recordCode', [
        { 'code.file.path': 'app/a.rb', 'code.line.number': '4', 'benchdog.frames': frames },
      ])
      .should.eql({ file: 'app/a.rb', line: 4 })
    await code.call('recordCode', [{ 'benchdog.frames': frames }]).should.eql({
      function: 'PaymentService#charge',
      file: 'app/services/payment_service.rb',
      line: 27,
    })
    await code.call('recordCode', [{ 'benchdog.frames': '[]' }]).should.equal(null)
    await code.call('recordCode', [{}]).should.equal(null)
  })
})
