import '@harnessed-ts/should/register'

import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'
import { it } from 'vitest'
import { parse } from 'yaml'

// The built command, as in refs.test.ts: `pnpm build` runs before the tests.
const bin = fileURLToPath(new URL('../dist/bin.js', import.meta.url))

/** The `benchdog` command, run as a process, as a harness. */
class CliHarness extends ComponentHarness {
  static create(): CliHarness {
    return new CliHarness({ driver: 'none' })
  }

  /** The output of any command, or its error output when it fails. */
  async exec(args: string[]): Promise<string> {
    try {
      return execFileSync(process.execPath, [bin, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (e) {
      return (e as { stderr: string }).stderr.trim()
    }
  }

  /** The exit code and the output of the command. */
  async run(args: string[]): Promise<{ code: number; output: string }> {
    try {
      const output = execFileSync(process.execPath, [bin, 'collector-config', ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      return { code: 0, output }
    } catch (e) {
      const error = e as { status: number; stderr: string }
      return { code: error.status, output: error.stderr.trim() }
    }
  }

  /** A path in the YAML config that the command prints. */
  async config(args: string[], path: string[]): Promise<unknown> {
    const { output } = await this.run(args)
    return path.reduce<unknown>(
      (value, key) => (value as Record<string, unknown>)?.[key],
      parse(output),
    )
  }
}
Harness({ host: testId('benchdog-cli-command') as Selector })(
  CliHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)

const command = CliHarness.create()

const rulesFile = (rules: unknown) => {
  const path = join(mkdtempSync(join(tmpdir(), 'benchdog-rules-')), 'rules.json')
  writeFileSync(path, JSON.stringify(rules))
  return path
}

it('prints the config with the rules of a file', async () => {
  const rules = rulesFile({ redact: [{ id: 'k', keys: ['password'], action: 'mask' }] })
  await command
    .config(
      ['--rules', rules, '--clickhouse', 'tcp://db:9000'],
      ['processors', 'redaction/benchdog_mask', 'blocked_key_patterns'],
    )
    .should.eql(['(?i)^(?:.*\\.)?(?:password)(?:\\..*)?$'])
  await command
    .config(
      ['--rules', rules, '--clickhouse', 'tcp://db:9000'],
      ['exporters', 'clickhouse', 'endpoint'],
    )
    .should.equal('tcp://db:9000')
})

it('takes the rules field of a client payload', async () => {
  const payload = rulesFile({
    flags: {},
    rules: { redact: [{ id: 'k', keys: ['token'], action: 'drop' }] },
  })
  await command
    .config(
      ['--rules', payload],
      ['processors', 'transform/benchdog', 'log_statements', '1', 'statements', '1'],
    )
    .should.equal('delete_matching_keys(log.attributes, "(?i)^(?:.*\\\\.)?(?:token)(?:\\\\..*)?$")')
})

it('sets the sampling and the CORS origins', async () => {
  const args = ['--keep-percent', '25', '--slow-ms', '800', '--cors', 'https://shop.example']
  await command
    .config(args, [
      'processors',
      'tail_sampling',
      'policies',
      '3',
      'probabilistic',
      'sampling_percentage',
    ])
    .should.equal(25)
  await command
    .config(args, ['receivers', 'otlp', 'protocols', 'http', 'cors', 'allowed_origins'])
    .should.eql(['https://shop.example'])
})

it('fails with the message of the compiler', async () => {
  const rules = rulesFile({ salt: 'short', redact: [{ id: 'k', keys: ['id'], action: 'hash' }] })
  await command.run(['--rules', rules]).should.eql({
    code: 2,
    output:
      'The Collector hash (hmac-sha256) needs a salt of 32 bytes or more. The salt has 5 bytes.',
  })
})

it('takes the rules and the events file of GET /observe/config', async () => {
  const config = rulesFile({ rules: {}, events: { events: { 'page.opened': {} } } })
  await command
    .config(['--config', config], ['service', 'pipelines', 'logs', 'processors'])
    .should.eql(['memory_limiter', 'transform/benchdog_events', 'transform/benchdog'])
})

it('prints the types of an events file', async () => {
  const schema = fileURLToPath(new URL('./fixtures/benchdog.events.json', import.meta.url))
  await command
    .exec(['events', 'codegen', '--schema', schema, '--lang', 'python'])
    .should.match(/^class CheckoutCompleted:$/m)
  await command
    .exec(['events', 'codegen', '--schema', schema, '--lang', 'go'])
    .should.equal('--lang must be ts, ruby or python')
})

it('adds the OpenSearch log sink', async () => {
  await command
    .config(
      ['--opensearch', 'http://search:9200'],
      ['service', 'pipelines', 'logs/otel', 'exporters'],
    )
    .should.eql(['clickhouse', 'opensearch'])
  await command
    .config(
      ['--opensearch', 'http://search:9200', '--opensearch-index', 'shop-logs'],
      ['exporters', 'opensearch'],
    )
    .should.eql({
      http: { endpoint: 'http://search:9200' },
      logs_index: 'shop-logs',
      logs_index_time_format: 'yyyy.MM.dd',
    })
})

it('signs in to OpenSearch with the user and the password of the environment', async () => {
  await command
    .config(
      ['--opensearch', 'https://search:9200', '--opensearch-auth'],
      ['extensions', 'basicauth/opensearch'],
    )
    .should.eql({
      client_auth: { username: '${env:OPENSEARCH_USER}', password: '${env:OPENSEARCH_PASSWORD}' },
    })
})

it('needs --opensearch for --opensearch-index and --opensearch-auth', async () => {
  await command.run(['--opensearch-auth']).should.eql({
    code: 2,
    output: '--opensearch-index and --opensearch-auth need --opensearch <url>',
  })
})
