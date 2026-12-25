import { writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SpanKind, trace } from '@opentelemetry/api'
import type { ExportResult } from '@opentelemetry/core'
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs'
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-base'
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-base'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  RedactingLogExporter,
  RedactingSpanExporter,
  honoServerTiming,
  startBenchdogOtel,
  traceModelCall,
  traced,
} from '../src/index.js'
import type { BenchdogOtel, BenchdogOtelOptions } from '../src/index.js'

let spans: InMemorySpanExporter
let logs: InMemoryLogRecordExporter
let otel: BenchdogOtel | undefined

const start = (options: Partial<BenchdogOtelOptions> = {}): BenchdogOtel =>
  (otel = startBenchdogOtel({
    service: 'shop',
    environment: 'test',
    spanExporter: spans,
    logExporter: logs,
    batch: false,
    ...options,
  }))

beforeEach(() => {
  spans = new InMemorySpanExporter()
  logs = new InMemoryLogRecordExporter()
})
afterEach(async () => {
  await otel?.shutdown().catch(() => {})
  otel = undefined
})

/** The attributes of the error record of a `traced()` call that throws `error`. */
const recordOf = async (error: unknown): Promise<Record<string, unknown>> => {
  await expect(
    traced('job', () => {
      throw error
    }),
  ).rejects.toBe(error)
  await otel!.flush()
  return { ...logs.getFinishedLogRecords()[0]?.attributes }
}

describe('an error message that looks like stack frames', () => {
  it('is not a frame, and no file of the message goes to the Collector', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'benchdog-otel-'))
    const file = join(dir, 'a.txt')
    const line = `line ${Date.now()}`
    writeFileSync(file, `${line}\n`)
    start()
    const record = await recordOf(new Error(`Bad input:\n    at evil (${file}:1:1)`))
    await rm(dir, { recursive: true })
    expect(record['benchdog.frames']).not.toContain(file)
    expect(record['benchdog.frames']).not.toContain(line)
    const [first] = JSON.parse(String(record['benchdog.frames'])) as { file: string }[]
    expect(first!.file).toMatch(/edges\.test\.ts$/)
  })

  it.each([
    ['gets a prefix', (m: string) => `load user: ${m}`],
    ['loses its end', (m: string) => m.slice(0, 5)],
    ['becomes empty', () => ''],
  ])('sends no line of a file when the message %s after the stack', async (_name, change) => {
    const dir = await mkdtemp(join(tmpdir(), 'benchdog-otel-'))
    const file = join(dir, 'a.txt')
    const line = `line ${Date.now()}`
    writeFileSync(file, `${line}\n`)
    start()
    const error = new Error(`Bad input:\n    at evil (${file}:1:1)`)
    // V8 makes the text of the stack at the first read, with the message of that time.
    expect(error.stack).toContain(file)
    error.message = change(error.message)
    const record = await recordOf(error)
    await rm(dir, { recursive: true })
    expect(record['benchdog.frames']).toContain('edges.test.ts')
    expect(record['benchdog.frames']).not.toContain(line)
  })

  it('keeps the top frame when the new message is also a word of its path', async () => {
    start()
    const error = new Error('users')
    error.stack = 'Error: old\n    at f (/app/users/late.mjs:1:2)\n    at g (/app/b.mjs:3:4)'
    const record = await recordOf(error)
    expect(JSON.parse(String(record['benchdog.frames']))).toMatchObject([
      { function: 'f', file: '/app/users/late.mjs' },
      { function: 'g', file: '/app/b.mjs' },
    ])
  })

  it.each([
    ['a message', new Error('Error')],
    ['no message', new Error()],
    ['a message of two lines', new Error('one\n\n1 !== 2\n')],
  ])('still sends the lines around a frame of an error with %s', async (_name, error) => {
    start()
    const record = await recordOf(error)
    const [first] = JSON.parse(String(record['benchdog.frames'])) as { context: unknown }[]
    expect(first!.context).toMatchObject({ lines: expect.any(Array) })
  })

  it('still gives a record when the message is not in the stack', async () => {
    start()
    const error = new Error('before')
    error.message = 'after'
    const record = await recordOf(error)
    expect(record['exception.message']).toBe('after')
    expect(String(record['benchdog.frames'])).toContain('edges.test.ts')
  })

  it('gives a record for a frame with a file URL that has a host', async () => {
    start()
    const error = new Error('x')
    error.stack = 'Error: x\n    at f (file://host/a.js:1:2)\n    at g (file:///b.js:3:4)'
    const record = await recordOf(error)
    expect(JSON.parse(String(record['benchdog.frames']))).toMatchObject([
      { function: 'f', file: 'file://host/a.js', line: 1, column: 2 },
      { function: 'g', file: '/b.js', line: 3, column: 4 },
    ])
  })
})

describe('a Collector that does not answer', () => {
  /** An exporter that fails each export. */
  const failing: SpanExporter = {
    export: (_spans: ReadableSpan[], done: (result: ExportResult) => void) =>
      done({ code: 1, error: new Error('no Collector') }),
    shutdown: async () => {},
  }

  it('does not keep the log records back', async () => {
    const { logger, flush, tracer } = start({ spanExporter: failing, batch: true })
    tracer.startSpan('a').end()
    logger.emit({ body: 'line' })
    await flush().catch(() => {})
    expect(logs.getFinishedLogRecords().map(r => r.body)).toEqual(['line'])
  })

  it('does not stop the shutdown: a later start gets its spans', async () => {
    const first = start({ spanExporter: failing, batch: true })
    first.tracer.startSpan('a').end()
    await first.shutdown().catch(() => {})
    start()
    trace.getTracer('benchdog').startSpan('b').end()
    await otel!.flush()
    expect(spans.getFinishedSpans().map(s => s.name)).toEqual(['b'])
  })
})

describe('an exporter that throws', () => {
  const failure = new Error('broken exporter')
  const broken = {
    export: () => {
      throw failure
    },
    shutdown: async () => {},
    forceFlush: async () => {},
  }

  it('gives a failed result for spans and for logs', async () => {
    const results = await Promise.all([
      new Promise<ExportResult>(done => new RedactingSpanExporter(broken, {}).export([], done)),
      new Promise<ExportResult>(done => new RedactingLogExporter(broken, {}).export([], done)),
    ])
    expect(results).toEqual([
      { code: 1, error: failure },
      { code: 1, error: failure },
    ])
  })
})

describe('traceModelCall', () => {
  const call = { provider: 'openai', model: 'm' }

  it('gives the result also when a message has no JSON', async () => {
    start()
    const input: Record<string, unknown> = {}
    input['self'] = input
    const result = await traceModelCall(
      { ...call, input },
      () => 'answer',
      () => ({ output: 1n }),
      { captureContent: true },
    )
    expect(result).toBe('answer')
    await otel!.flush()
    expect(Object.keys(spans.getFinishedSpans()[0]!.attributes)).not.toContain(
      'gen_ai.input.messages',
    )
  })

  it('throws the same value again, also when it is undefined', async () => {
    start()
    await expect(
      traceModelCall(
        call,
        () => Promise.reject(),
        () => ({}),
      ),
    ).rejects.toBeUndefined()
    await otel!.flush()
    expect(spans.getFinishedSpans()[0]!.attributes['error.type']).toBe('Error')
  })

  it('leaves out the attributes that the result does not have', async () => {
    start()
    await traceModelCall(
      call,
      () => null,
      () => ({}),
      { prices: { m: { input: 1, output: 1 } } },
    )
    await otel!.flush()
    expect(spans.getFinishedSpans()[0]!.attributes).toEqual({
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'openai',
      'gen_ai.request.model': 'm',
      'benchdog.gen_ai.cost_usd': 0,
    })
  })
})

describe('honoServerTiming', () => {
  it('adds the header to a response of fetch(), whose headers cannot change', async () => {
    const { tracer } = start()
    const c = { res: await fetch('data:text/html,<p>hi</p>') }
    await tracer.startActiveSpan('GET /', { kind: SpanKind.SERVER }, async span => {
      await honoServerTiming()(c, async () => {})
      span.end()
    })
    expect(c.res.headers.get('server-timing')).toMatch(/^traceparent;desc="00-/)
    expect(await c.res.text()).toBe('<p>hi</p>')
  })

  it('adds its entry to the Server-Timing header of a fetch() response in Hono', async () => {
    const upstream = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'server-timing': 'db;dur=5' })
      res.end('<p>hi</p>')
    })
    await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
    const { port } = upstream.address() as AddressInfo
    const { tracer } = start()
    const app = new Hono()
    app.use(honoServerTiming())
    app.get('/', () => fetch(`http://127.0.0.1:${port}/`))
    const response = await tracer.startActiveSpan(
      'GET /',
      { kind: SpanKind.SERVER },
      async span => {
        const r = await app.request('/')
        span.end()
        return r
      },
    )
    expect(response.headers.get('server-timing')).toMatch(/^db;dur=5, traceparent;desc="00-/)
    expect(await response.text()).toBe('<p>hi</p>')
    await new Promise(resolve => upstream.close(resolve))
  })
})
