import '@harnessed-ts/should/register'

import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'
import { describe, it } from 'vitest'

import { codeTelemetry } from '../src/index.js'
import type { CodeCommandOptions } from '../src/index.js'

const FILE = 'app/services/payment_service.rb'

/** `benchdog code` against a fake API and a fake git, as a harness. */
class CodeCommandHarness extends ComponentHarness {
  static create(lines: unknown[] = LINES): CodeCommandHarness {
    const harness = new CodeCommandHarness({ driver: 'none' })
    harness.lines = lines
    return harness
  }

  lines: unknown[] = []
  requests: string[] = []
  inits: unknown[] = []
  failure: Response | undefined

  /** Runs the command, and gives what it prints and its exit code: `<code>\n<output>`. */
  async run(target: string, extra: Partial<CodeCommandOptions> = {}): Promise<string> {
    const result = await codeTelemetry({
      api: 'https://shop.example/benchdog/api',
      environment: 'staging',
      target,
      days: 7,
      json: false,
      cwd: '/home/you/alder/shop/api',
      git: args => {
        if (args.join(' ') === 'rev-parse --show-toplevel') return '/home/you/alder/shop\n'
        throw new Error('git failed')
      },
      ...extra,
      fetch: async (url, init) => {
        this.requests.push(String(url))
        this.inits.push(init)
        if (this.failure) return this.failure
        const u = new URL(String(url))
        if (u.pathname.endsWith('/observe/issues')) {
          return Response.json({
            issues: [{ fingerprint: 'e3c1', type: 'PaymentDeclined', message: 'card_declined' }],
          })
        }
        return Response.json({
          file: u.searchParams.get('file'),
          service: 'shop-api',
          lines: this.lines,
        })
      },
    })
    return `${result.code}\n${result.output}`
  }

  async sentInits(): Promise<unknown[]> {
    return this.inits
  }

  async sent(): Promise<string[]> {
    return this.requests.map(r => r.replace(/&?(from|to)=[^&]*/g, ''))
  }
}

const LINES = [
  {
    line: 18,
    function: 'PaymentService#charge',
    service: 'shop-api',
    spans: 12431,
    p95Ms: 910,
    errors: 0,
    issues: [],
    logs: {},
  },
  {
    line: 27,
    function: 'PaymentService#charge',
    service: 'shop-api',
    spans: 0,
    p95Ms: 0,
    errors: 38,
    issues: ['e3c1'],
    logs: {},
  },
]

const host: Selector = testId('benchdog-cli')
Harness({ host })(
  CodeCommandHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)

describe('benchdog code (FR-19)', () => {
  it('prints the telemetry of a line and the link of the Code page', async () => {
    const h = CodeCommandHarness.create()
    await h
      .run(`${FILE}:27`)
      .should.equal(
        [
          '0',
          `${FILE}:27 PaymentService#charge (shop-api, last 7 days)`,
          '38 errors in 1 issue: PaymentDeclined: card_declined',
          '0 spans, 0 logs',
          `https://shop.example/benchdog/#/code?file=${encodeURIComponent(FILE)}&line=27`,
          '',
        ].join('\n'),
      )
    await h
      .sent()
      .should.include(
        `https://shop.example/benchdog/api/observe/code?environment=staging&file=${encodeURIComponent(FILE)}&days=7`,
      )
  })

  it('prints each line of a file', async () => {
    await CodeCommandHarness.create()
      .run(FILE)
      .should.equal(
        [
          '0',
          `${FILE} (shop-api, last 7 days)`,
          '  18 PaymentService#charge: 12431 spans (p95 910 ms), 0 errors, 0 logs',
          '  27 PaymentService#charge: 0 spans, 38 errors, 0 logs',
          `https://shop.example/benchdog/#/code?file=${encodeURIComponent(FILE)}`,
          '',
        ].join('\n'),
      )
  })

  it('makes an absolute path relative to the git root', async () => {
    const h = CodeCommandHarness.create()
    await h.run(`/home/you/alder/shop/${FILE}:27`)
    await h.sent().should.have.length(2)
    await h
      .sent()
      .should.include(
        `https://shop.example/benchdog/api/observe/code?environment=staging&file=${encodeURIComponent(FILE)}&days=7`,
      )
  })

  it('refuses a path outside the git root with exit code 2', async () => {
    await CodeCommandHarness.create()
      .run('/etc/passwd')
      .should.equal('2\n/etc/passwd is outside the git root /home/you/alder/shop\n')
  })

  it('says so when the file has no telemetry, with exit code 0', async () => {
    await CodeCommandHarness.create([])
      .run(FILE)
      .should.equal(
        `0\nNo spans, errors or logs from this file in the last 7 days. Code origin needs SDK 0.7 or later.\n`,
      )
  })

  it('prints the response with --json', async () => {
    const out = await CodeCommandHarness.create().run(FILE, { json: true })
    await CodeCommandHarness.create()
      .run(FILE, { json: true })
      .should.contain('"service": "shop-api"')
    await CodeCommandHarness.create().run(FILE, { json: true }).should.equal(out)
  })

  it('refuses an absolute path when the folder is not in a git repository', async () => {
    await CodeCommandHarness.create()
      .run('/etc/passwd', {
        git: () => {
          throw new Error('not a git repository')
        },
      })
      .should.equal('2\n/etc/passwd is absolute, and the folder is not in a git repository\n')
  })

  it('reports an API error with its title and exit code 1', async () => {
    const forbidden = CodeCommandHarness.create()
    forbidden.failure = Response.json({ title: 'Forbidden' }, { status: 403 })
    await forbidden.run(FILE).should.equal('1\nThe API answered 403 Forbidden\n')
    const broken = CodeCommandHarness.create()
    broken.failure = new Response('x', { status: 500 })
    await broken.run(FILE).should.equal('1\nThe API answered 500\n')
  })

  it('sends the token as a bearer header', async () => {
    const h = CodeCommandHarness.create()
    await h.run(FILE, { token: 's3cret' })
    await h.sentInits().should.deep.equal([{ headers: { authorization: 'Bearer s3cret' } }])
  })

  it('sends no header without a token', async () => {
    const h = CodeCommandHarness.create()
    await h.run(FILE)
    await h.sentInits().should.deep.equal([{}])
  })

  it('prints the spans of a line with no errors, and the service of the file', async () => {
    await CodeCommandHarness.create([
      {
        line: 5,
        function: 'f',
        service: '',
        spans: 3,
        p95Ms: 1,
        errors: 0,
        issues: [],
        logs: { a: 2, b: 1 },
      },
    ])
      .run(`${FILE}:5`)
      .should.equal(
        [
          '0',
          `${FILE}:5 f (shop-api, last 7 days)`,
          '3 spans, 3 logs',
          `https://shop.example/benchdog/#/code?file=${encodeURIComponent(FILE)}&line=5`,
          '',
        ].join('\n'),
      )
  })

  it('prints the errors of a line when no issue matches', async () => {
    await CodeCommandHarness.create([
      {
        line: 5,
        function: 'f',
        service: 'x',
        spans: 1,
        p95Ms: 1,
        errors: 1,
        issues: ['zz'],
        logs: {},
      },
    ])
      .run(`${FILE}:5`)
      .should.contain('1 error in 1 issue\n1 span, 0 logs')
  })
})
