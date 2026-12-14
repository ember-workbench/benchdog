import '@harnessed-ts/should/register'

import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'
import { it } from 'vitest'
import { parse } from 'yaml'

// The built command, as in collector-config.test.ts: `pnpm build` runs before the tests.
const bin = fileURLToPath(new URL('../dist/bin.js', import.meta.url))
const compose = readFileSync(
  fileURLToPath(new URL('../../../collector/docker-compose.yml', import.meta.url)),
  'utf8',
)

interface Spec {
  projectId: string
  environmentId: string
  services: Record<
    string,
    {
      image?: string
      repo?: string
      variables: Record<string, string>
      volume?: { mountPath: string }
      domain?: { port: number; custom?: string }
    }
  >
}

/** `benchdog deploy railway` and `benchdog migrate`, run as a process, as a harness. */
class RailwayHarness extends ComponentHarness {
  static create(): RailwayHarness {
    return new RailwayHarness({ driver: 'none' })
  }

  /**
   * The exit code and the output of a command. It runs async, so a stub server in this process
   * can answer it.
   */
  async run(
    args: string[],
    env: Record<string, string> = {},
  ): Promise<{ code: number; output: string }> {
    try {
      const { stdout } = await promisify(execFile)(process.execPath, [bin, ...args], {
        encoding: 'utf8',
        env: { ...process.env, CLICKHOUSE_PASSWORD: '', ...env },
      })
      return { code: 0, output: stdout }
    } catch (e) {
      const error = e as { code: number; stderr: string }
      return { code: error.code, output: error.stderr.trim() }
    }
  }

  /** The Railyard spec that `deploy railway` prints. */
  async spec(args: string[], env?: Record<string, string>): Promise<Spec> {
    const { output } = await this.run(
      ['deploy', 'railway', '--project', 'p1', '--environment', 'e1', ...args],
      env,
    )
    return JSON.parse(output) as Spec
  }

  /** A service of the spec. */
  async service(name: string, args: string[] = [], env?: Record<string, string>) {
    return (await this.spec(args, env)).services[name]
  }

  /** A field of a service of the spec. */
  async field(name: string, key: string, args: string[] = []): Promise<unknown> {
    return ((await this.service(name, args)) as Record<string, unknown>)[key]
  }

  /** The variables of a service of the spec. */
  async variables(name: string): Promise<Record<string, string>> {
    return (await this.field(name, 'variables')) as Record<string, string>
  }

  /** The ClickHouse exporter of the Collector config. */
  async exporter(args: string[]): Promise<Record<string, unknown>> {
    return (await this.config(args, ['exporters', 'clickhouse'])) as Record<string, unknown>
  }

  /** Two new passwords, when $CLICKHOUSE_PASSWORD is not set: their form, and if they differ. */
  async passwords(): Promise<{ hex: boolean[]; differ: boolean }> {
    const one = async () =>
      ((await this.field('clickhouse', 'variables')) as Record<string, string>).CLICKHOUSE_PASSWORD!
    const both = [await one(), await one()]
    return { hex: both.map(p => /^[0-9a-f]{64}$/.test(p)), differ: both[0] !== both[1] }
  }

  /** The first line of each statement that ClickHouse got. */
  requests: string[] = []

  /** Runs `migrate` against a stub of the ClickHouse HTTP interface. */
  async migrate(args: string[]): Promise<{ code: number; output: string }> {
    this.requests = []
    const server = createServer((request, response) => {
      let body = ''
      request.on('data', chunk => (body += chunk))
      request.on('end', () => {
        this.requests.push(`${request.headers['x-clickhouse-user']} ${body.split('\n')[0]}`)
        response.end('')
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    try {
      return await this.run(['migrate', ...args.map(arg => arg.replace('PORT', String(port)))])
    } finally {
      server.close()
    }
  }

  /** The first and the last statement that ClickHouse got. */
  async firstAndLast(): Promise<string[]> {
    return [this.requests[0]!, this.requests.at(-1)!]
  }

  /** The first and the last statement that a command prints. */
  async sqlEnds(args: string[]): Promise<string[]> {
    const lines = (await this.run(args)).output.trim().split('\n')
    return [lines[0]!, lines.at(-1)!]
  }

  /** A file of the repository. */
  async file(path: string): Promise<string> {
    return readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), 'utf8')
  }

  /** A path in the Collector config. */
  async config(args: string[], path: string[]): Promise<unknown> {
    return path.reduce<unknown>(
      (value, key) => (value as Record<string, unknown>)?.[key],
      await this.collectorConfig(args),
    )
  }

  /** The Collector config (YAML) in the spec. */
  async collectorConfig(args: string[]): Promise<Record<string, unknown>> {
    const spec = await this.spec(args)
    return parse(spec.services.collector!.variables.BENCHDOG_COLLECTOR_CONFIG!) as Record<
      string,
      unknown
    >
  }
}
Harness({ host: testId('benchdog-cli-railway') as Selector })(
  RailwayHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)

const command = RailwayHarness.create()
const image = (name: string) => compose.match(new RegExp(`image: (${name}:\\S+)`))![1]

it('runs ClickHouse from the image of docker compose, with a volume, a password and no public domain', async () => {
  await command.spec([], { CLICKHOUSE_PASSWORD: 's3cret-from-env' }).should.eql({
    projectId: 'p1',
    environmentId: 'e1',
    services: {
      clickhouse: {
        image: image('clickhouse/clickhouse-server'),
        variables: {
          CLICKHOUSE_USER: 'benchdog',
          CLICKHOUSE_PASSWORD: 's3cret-from-env',
          CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT: '1',
        },
        volume: { mountPath: '/var/lib/clickhouse' },
      },
      collector: (await command.spec([])).services.collector,
    },
  })
})

it('gives ClickHouse a public HTTP domain only with --public-clickhouse', async () => {
  await command.field('clickhouse', 'domain', ['--public-clickhouse']).should.eql({ port: 8123 })
})

it('makes a new password of 32 bytes when $CLICKHOUSE_PASSWORD is not set', async () => {
  await command.passwords().should.eql({ hex: [true, true], differ: true })
})

it('builds the Collector from the Dockerfile of the repo, with the image of docker compose', async () => {
  const args = ['--domain', 'otel.shop.example']
  await command.field('collector', 'repo', args).should.equal('ember-workbench/benchdog')
  await command
    .field('collector', 'repo', ['--repo', 'shop/benchdog'])
    .should.equal('shop/benchdog')
  await command
    .field('collector', 'domain', args)
    .should.eql({ port: 4318, custom: 'otel.shop.example' })
  await command.variables('collector').should.include({
    RAILWAY_DOCKERFILE_PATH: 'collector/railway.Dockerfile',
    PORT: '4318',
    CLICKHOUSE_USER: '${{clickhouse.CLICKHOUSE_USER}}',
    CLICKHOUSE_PASSWORD: '${{clickhouse.CLICKHOUSE_PASSWORD}}',
  })
  await command
    .file('collector/railway.Dockerfile')
    .should.include(`FROM ${image('otel/opentelemetry-collector-contrib')}\n`)
  await command
    .file('collector/railway.Dockerfile')
    .should.include('CMD ["--config=env:BENCHDOG_COLLECTOR_CONFIG"]')
})

it('sends the Collector to ClickHouse on the private network, with the CORS origins', async () => {
  const args = ['--cors', 'https://shop.example', '--keep-percent', '25']
  await command.exporter(args).should.include({
    endpoint: 'tcp://clickhouse.railway.internal:9000',
    username: '${env:CLICKHOUSE_USER}',
    password: '${env:CLICKHOUSE_PASSWORD}',
  })
  await command
    .config(args, ['receivers', 'otlp', 'protocols', 'http', 'cors', 'allowed_origins'])
    .should.eql(['https://shop.example'])
})

it('needs a project and an environment', async () => {
  await command.run(['deploy', 'railway', '--project', 'p1']).should.eql({
    code: 2,
    output: 'deploy railway needs --project <id> and --environment <id>',
  })
  await command.run(['deploy', 'fly']).should.eql({
    code: 2,
    output: 'deploy needs a target: railway',
  })
})

it('applies the schema over the HTTP interface of ClickHouse', async () => {
  await command
    .migrate(['--url', 'http://benchdog:pw@127.0.0.1:PORT', '--events-days', '90'])
    .should.eql({ code: 0, output: 'The benchdog schema is up to date.\n' })
  await command
    .firstAndLast()
    .should.eql([
      'benchdog CREATE DATABASE IF NOT EXISTS benchdog',
      'benchdog ALTER TABLE benchdog.bd_events MODIFY TTL toDateTime(Timestamp) + toIntervalDay(90)',
    ])
  await command
    .run(['migrate'])
    .should.eql({ code: 2, output: 'migrate needs --url <url> or --sql' })
})

it('prints the schema as SQL for clickhouse-client in the private network', async () => {
  await command
    .sqlEnds(['migrate', '--sql', '--events-days', '90'])
    .should.eql([
      'CREATE DATABASE IF NOT EXISTS benchdog;',
      'ALTER TABLE benchdog.bd_events MODIFY TTL toDateTime(Timestamp) + toIntervalDay(90);',
    ])
})
