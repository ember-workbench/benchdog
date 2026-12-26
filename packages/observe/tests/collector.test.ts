import '@harnessed-ts/should/register'

import { readFileSync } from 'node:fs'

import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'
import type { ObserveRules } from '@benchdog-ts/core'
import { describe, it } from 'vitest'

import {
  COMPOSE_COLLECTOR,
  COMPOSE_COLLECTOR_OPENSEARCH,
  collectorConfig,
  collectorYaml,
  re2Pattern,
} from '../src/index.js'
import type { CollectorOptions } from '../src/index.js'

const SALT = '0123456789abcdef0123456789abcdef'
const clickhouse = { endpoint: 'tcp://clickhouse:9000', database: 'benchdog' }

/** The Collector config compiler, as a harness. */
class CollectorConfigHarness extends ComponentHarness {
  static create(): CollectorConfigHarness {
    return new CollectorConfigHarness({ driver: 'none' })
  }

  /** The processors of a pipeline, in order. */
  async pipeline(options: CollectorOptions, name: string): Promise<string[]> {
    const pipeline = collectorConfig(options).service.pipelines[name]
    return pipeline
      ? [...pipeline.receivers, '|', ...pipeline.processors, '|', ...pipeline.exporters]
      : []
  }

  async processor(options: CollectorOptions, name: string): Promise<unknown> {
    return collectorConfig(options).processors[name] ?? null
  }

  /** True when the statements of the event checks hold the text. */
  async statementsHave(options: CollectorOptions, text: string): Promise<boolean> {
    const processor = collectorConfig(options).processors['transform/benchdog_events'] as {
      log_statements: { statements: string[] }[]
    }
    return processor.log_statements.some(group => group.statements.join('\n').includes(text))
  }

  /** The CORS options of the OTLP/HTTP receiver, or null with no origins. */
  async cors(options: CollectorOptions): Promise<unknown> {
    const { otlp } = collectorConfig(options).receivers as {
      otlp: { protocols: { http: { cors?: unknown } } }
    }
    return otlp.protocols.http.cors ?? null
  }

  async connector(options: CollectorOptions, name: string): Promise<unknown> {
    return collectorConfig(options).connectors[name] ?? null
  }

  async exporter(options: CollectorOptions, name: string): Promise<unknown> {
    return collectorConfig(options).exporters[name] ?? null
  }

  async extension(options: CollectorOptions, name: string): Promise<unknown> {
    return collectorConfig(options).extensions?.[name] ?? null
  }

  async serviceExtensions(options: CollectorOptions): Promise<string[]> {
    return collectorConfig(options).service.extensions ?? []
  }

  /** The error message of the compiler, or `''`. */
  async error(options: CollectorOptions): Promise<string> {
    try {
      collectorConfig(options)
      return ''
    } catch (e) {
      return (e as Error).message
    }
  }

  async re2(pattern: string): Promise<string> {
    return re2Pattern(pattern)
  }

  async yaml(options: CollectorOptions): Promise<string> {
    return collectorYaml(options)
  }
}
Harness({ host: testId('benchdog-collector-config') as Selector })(
  CollectorConfigHarness as abstract new (
    env: EnvConfig,
    parentScope?: readonly Selector[],
  ) => unknown,
  undefined as never,
)

const compiler = CollectorConfigHarness.create()
const withRules = (rules: ObserveRules): CollectorOptions => ({ clickhouse, rules })

describe('pipelines', () => {
  it('sends traces through tail sampling to ClickHouse', async () => {
    await compiler
      .pipeline({ clickhouse }, 'traces')
      .should.eql([
        'otlp',
        '|',
        'memory_limiter',
        'transform/benchdog',
        'tail_sampling',
        '|',
        'clickhouse',
      ])
  })

  it('sends rejected events to the rejects table, and other events to the events table', async () => {
    await compiler
      .pipeline({ clickhouse }, 'logs')
      .should.eql(['otlp', '|', 'memory_limiter', 'transform/benchdog', '|', 'routing/events'])
    await compiler
      .pipeline({ clickhouse }, 'logs/rejects')
      .should.eql(['routing/events', '|', '|', 'clickhouse/rejects'])
    await compiler.connector({ clickhouse }, 'routing/events').should.eql({
      default_pipelines: ['logs/otel'],
      table: [
        {
          context: 'log',
          condition: 'log.event_name == "benchdog.replay"',
          pipelines: ['logs/replays'],
        },
        {
          context: 'log',
          condition: 'log.attributes["benchdog.reject"] != nil',
          pipelines: ['logs/rejects'],
        },
        { context: 'log', condition: 'log.event_name != ""', pipelines: ['logs/events'] },
      ],
    })
    await compiler
      .pipeline({ clickhouse }, 'logs/events')
      .should.eql(['routing/events', '|', '|', 'clickhouse/events'])
    await compiler
      .pipeline({ clickhouse }, 'logs/replays')
      .should.eql(['routing/events', '|', '|', 'clickhouse/replays'])
    await compiler.exporter({ clickhouse }, 'clickhouse/events').should.eql({
      endpoint: 'tcp://clickhouse:9000',
      database: 'benchdog',
      create_schema: false,
      logs_table_name: 'bd_events',
      sending_queue: { batch: { flush_timeout: '5s', min_size: 10000 } },
    })
  })

  it('puts the redaction processors before sampling, in each pipeline', async () => {
    const options = withRules({
      salt: SALT,
      redact: [
        { id: 'k', keys: ['password'], action: 'drop' },
        { id: 'h', detect: ['email'], action: 'hash' },
        { id: 'm', pattern: 'ORD-[0-9]{6}', action: 'mask' },
      ],
    })
    await compiler
      .pipeline(options, 'traces')
      .should.eql([
        'otlp',
        '|',
        'memory_limiter',
        'transform/benchdog',
        'redaction/benchdog_hash',
        'redaction/benchdog_mask',
        'tail_sampling',
        '|',
        'clickhouse',
      ])
    await compiler
      .pipeline(options, 'logs')
      .should.eql([
        'otlp',
        '|',
        'memory_limiter',
        'transform/benchdog',
        'redaction/benchdog_hash',
        'redaction/benchdog_mask',
        '|',
        'routing/events',
      ])
  })
})

describe('redaction rules', () => {
  it('flattens nested attributes, and compiles a key drop to delete_matching_keys', async () => {
    const drop =
      'delete_matching_keys(attributes, "(?i)^(?:.*\\\\.)?(?:password|api\\\\.key)(?:\\\\..*)?$")'
    const statements = (target: string) => [
      `flatten(${target})`,
      drop.replace('attributes', target),
    ]
    await compiler
      .processor(
        withRules({ redact: [{ id: 'k', keys: ['password', 'api.key'], action: 'drop' }] }),
        'transform/benchdog',
      )
      .should.eql({
        error_mode: 'ignore',
        trace_statements: [
          { context: 'resource', statements: statements('resource.attributes') },
          { context: 'span', statements: statements('span.attributes') },
        ],
        log_statements: [
          { context: 'resource', statements: statements('resource.attributes') },
          { context: 'log', statements: statements('log.attributes') },
        ],
        metric_statements: [
          { context: 'resource', statements: statements('resource.attributes') },
          { context: 'datapoint', statements: statements('datapoint.attributes') },
        ],
      })
  })

  it('flattens the attributes with no rules', async () => {
    await compiler.processor({ clickhouse }, 'transform/benchdog').should.eql({
      error_mode: 'ignore',
      trace_statements: [
        { context: 'resource', statements: ['flatten(resource.attributes)'] },
        { context: 'span', statements: ['flatten(span.attributes)'] },
      ],
      log_statements: [
        { context: 'resource', statements: ['flatten(resource.attributes)'] },
        { context: 'log', statements: ['flatten(log.attributes)'] },
      ],
      metric_statements: [
        { context: 'resource', statements: ['flatten(resource.attributes)'] },
        { context: 'datapoint', statements: ['flatten(datapoint.attributes)'] },
      ],
    })
  })

  it('compiles hash rules to a redaction processor with the HMAC of the salt', async () => {
    await compiler
      .processor(
        withRules({
          salt: SALT,
          redact: [
            { id: 'k', keys: ['user.id'], action: 'hash' },
            { id: 'v', pattern: 'ORD-[0-9]{6}', action: 'hash' },
          ],
        }),
        'redaction/benchdog_hash',
      )
      .should.eql({
        allow_all_keys: true,
        blocked_key_patterns: ['(?i)^(?:.*\\.)?(?:user\\.id)(?:\\..*)?$'],
        blocked_values: ['ORD-[0-9]{6}'],
        hash_function: 'hmac-sha256',
        hmac_key: SALT,
        summary: 'silent',
      })
  })

  it('compiles mask rules, and value drop rules, to a masking processor', async () => {
    await compiler
      .processor(
        withRules({
          redact: [
            { id: 'k', keys: ['card'], action: 'mask' },
            { id: 'v', detect: ['jwt', 'email'], action: 'drop' },
          ],
        }),
        'redaction/benchdog_mask',
      )
      .should.eql({
        allow_all_keys: true,
        blocked_key_patterns: ['(?i)^(?:.*\\.)?(?:card)(?:\\..*)?$'],
        blocked_values: [
          '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,}',
          'eyJ[A-Za-z0-9_-]+\\.eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]*',
        ],
        masking_string: '[REDACTED]',
        summary: 'silent',
      })
  })

  it('leaves out the redaction processors that no rule needs', async () => {
    await compiler.processor({ clickhouse }, 'redaction/benchdog_hash').should.be.null()
    await compiler.processor({ clickhouse }, 'redaction/benchdog_mask').should.be.null()
  })

  it('refuses a hash rule with a salt of less than 32 bytes', async () => {
    await compiler
      .error(withRules({ salt: 's3cret', redact: [{ id: 'k', keys: ['id'], action: 'hash' }] }))
      .should.equal(
        'The Collector hash (hmac-sha256) needs a salt of 32 bytes or more. The salt has 6 bytes.',
      )
    await compiler
      .error(withRules({ redact: [{ id: 'k', keys: ['id'], action: 'mask' }] }))
      .should.equal('')
  })

  it('removes lookaround from a detector, because RE2 has none', async () => {
    await compiler.re2('(?<![0-9.])[0-9]+(?![0-9]|\\.[0-9])').should.equal('[0-9]+')
    await compiler.re2('ID\\([0-9]+\\)').should.equal('ID\\([0-9]+\\)')
  })
})

describe('the events file', () => {
  const events = {
    events: {
      'checkout.completed': {
        properties: {
          total: { type: 'number' as const },
          plan: { enum: ['free', 'pro', null] },
          'a/b': { type: ['string' as const, 'boolean' as const] },
        },
        required: ['order_id', 'total'],
      },
      'page.opened': {},
    },
  }

  it('checks the events first in the logs pipeline', async () => {
    await compiler
      .pipeline({ clickhouse, events }, 'logs')
      .should.eql([
        'otlp',
        '|',
        'memory_limiter',
        'transform/benchdog_events',
        'transform/benchdog',
        '|',
        'routing/events',
      ])
  })

  it('compiles the top level of each event to statements that set the reject reason', async () => {
    const a = (name: string) => `log.attributes["${name}"]`
    const open = `log.attributes["benchdog.reject"] == nil`
    const is = (name: string) => `log.event_name == "${name}" and ${open}`
    await compiler.processor({ clickhouse, events }, 'transform/benchdog_events').should.eql({
      error_mode: 'ignore',
      log_statements: [
        {
          context: 'log',
          statements: [
            'set(log.attributes["benchdog.reject"], "UNKNOWN_EVENT ") where log.event_name != "" and log.event_name != "benchdog.replay" and not (log.event_name == "checkout.completed" or log.event_name == "page.opened")',
            `set(log.attributes["benchdog.reject"], "TYPE /a~1b") where ${is('checkout.completed')} and ${a('a/b')} != nil and not (IsString(${a('a/b')}) or IsBool(${a('a/b')}))`,
            `set(log.attributes["benchdog.reject"], "REQUIRED /order_id") where ${is('checkout.completed')} and ${a('order_id')} == nil`,
            `set(log.attributes["benchdog.reject"], "ENUM /plan") where ${is('checkout.completed')} and ${a('plan')} != nil and not (${a('plan')} == "free" or ${a('plan')} == "pro" or ${a('plan')} == nil)`,
            `set(log.attributes["benchdog.reject"], "REQUIRED /total") where ${is('checkout.completed')} and ${a('total')} == nil`,
            `set(log.attributes["benchdog.reject"], "TYPE /total") where ${is('checkout.completed')} and ${a('total')} != nil and not (IsInt(${a('total')}) or IsDouble(${a('total')}))`,
          ],
        },
      ],
    })
  })

  it('reads a required list that is a text as a set of its characters, as before', async () => {
    const odd = {
      events: { e: { properties: { pl: {} }, required: 'plan' } },
    } as unknown as CollectorOptions['events']
    const options = { clickhouse, events: odd }
    await compiler.statementsHave(options, 'REQUIRED /p"').should.equal(true)
    await compiler.statementsHave(options, 'REQUIRED /pl').should.equal(false)
  })

  it('rejects each event with an empty events file', async () => {
    await compiler
      .processor({ clickhouse, events: { events: {} } }, 'transform/benchdog_events')
      .should.eql({
        error_mode: 'ignore',
        log_statements: [
          {
            context: 'log',
            statements: [
              'set(log.attributes["benchdog.reject"], "UNKNOWN_EVENT ") where log.event_name != "" and log.event_name != "benchdog.replay"',
            ],
          },
        ],
      })
  })
})

describe('CORS', () => {
  // The RUM SDK sends `content-type: application/json`, so the browser asks for that header in the
  // preflight. Without it in the list, the Collector refuses each record of the page.
  it('allows the content type of the RUM records and the trace headers', async () => {
    await compiler
      .cors({ clickhouse, otlp: { corsOrigins: ['https://shop.example'] } })
      .should.eql({
        allowed_origins: ['https://shop.example'],
        allowed_headers: ['content-type', 'traceparent', 'tracestate', 'baggage'],
      })
  })

  it('has no CORS options with no origins', async () => {
    await compiler.cors({ clickhouse }).should.eql(null)
  })
})

describe('sampling', () => {
  it('keeps errors, slow traces, replay traces and a percentage of the rest', async () => {
    await compiler
      .processor({ clickhouse, sampling: { keepPercent: 25, slowMs: 500 } }, 'tail_sampling')
      .should.eql({
        decision_wait: '10s',
        num_traces: 100000,
        expected_new_traces_per_sec: 1000,
        decision_cache: { sampled_cache_size: 500000, non_sampled_cache_size: 500000 },
        policies: [
          { name: 'errors', type: 'status_code', status_code: { status_codes: ['ERROR'] } },
          { name: 'slow', type: 'latency', latency: { threshold_ms: 500 } },
          {
            name: 'replay',
            type: 'ottl_condition',
            ottl_condition: {
              error_mode: 'ignore',
              span: ['span.attributes["benchdog.replay"] == true'],
            },
          },
          { name: 'rest', type: 'probabilistic', probabilistic: { sampling_percentage: 25 } },
        ],
      })
  })
})

it('collector/otelcol.yaml is the compiled config for docker compose', async () => {
  const committed = readFileSync(
    new URL('../../../collector/otelcol.yaml', import.meta.url),
    'utf8',
  )
  await compiler.yaml(COMPOSE_COLLECTOR).should.equal(committed)
})

describe('the OpenSearch log sink', () => {
  const opensearch = { endpoint: 'http://opensearch:9200' }

  it('sends no data to OpenSearch with no opensearch option', async () => {
    await compiler.exporter({ clickhouse }, 'opensearch').should.equal(null)
    await compiler
      .pipeline({ clickhouse }, 'logs/otel')
      .should.eql(['routing/events', '|', '|', 'clickhouse'])
    await compiler.serviceExtensions({ clickhouse }).should.eql([])
  })

  it('sends the log records to OpenSearch and to ClickHouse', async () => {
    await compiler
      .pipeline({ clickhouse, opensearch }, 'logs/otel')
      .should.eql(['routing/events', '|', '|', 'clickhouse', 'opensearch'])
    await compiler.exporter({ clickhouse, opensearch }, 'opensearch').should.eql({
      http: { endpoint: 'http://opensearch:9200' },
      logs_index: 'benchdog-logs',
      logs_index_time_format: 'yyyy.MM.dd',
    })
  })

  it('sends no events, rejects, replays or spans to OpenSearch', async () => {
    for (const name of ['logs/events', 'logs/rejects', 'logs/replays', 'traces', 'metrics']) {
      const without = await compiler.pipeline({ clickhouse }, name)
      await compiler.pipeline({ clickhouse, opensearch }, name).should.eql(without)
    }
  })

  it('sends the log records after the redaction rules', async () => {
    const options = { ...withRules({ redact: [] }), opensearch }
    await compiler
      .pipeline(options, 'logs')
      .should.eql(['otlp', '|', 'memory_limiter', 'transform/benchdog', '|', 'routing/events'])
  })

  it('uses the index of the option', async () => {
    await compiler
      .exporter({ clickhouse, opensearch: { ...opensearch, index: 'shop-logs' } }, 'opensearch')
      .should.eql({
        http: { endpoint: 'http://opensearch:9200' },
        logs_index: 'shop-logs',
        logs_index_time_format: 'yyyy.MM.dd',
      })
  })

  it('signs in with basic auth when the option has a user', async () => {
    const options = {
      clickhouse,
      opensearch: { ...opensearch, username: 'bd', password: '${env:OPENSEARCH_PASSWORD}' },
    }
    await compiler.extension(options, 'basicauth/opensearch').should.eql({
      client_auth: { username: 'bd', password: '${env:OPENSEARCH_PASSWORD}' },
    })
    await compiler.serviceExtensions(options).should.eql(['basicauth/opensearch'])
    await compiler.exporter(options, 'opensearch').should.eql({
      http: {
        endpoint: 'http://opensearch:9200',
        auth: { authenticator: 'basicauth/opensearch' },
      },
      logs_index: 'benchdog-logs',
      logs_index_time_format: 'yyyy.MM.dd',
    })
  })
})

it('collector/otelcol.opensearch.yaml is the compiled config for the OpenSearch override', async () => {
  const committed = readFileSync(
    new URL('../../../collector/otelcol.opensearch.yaml', import.meta.url),
    'utf8',
  )
  await compiler.yaml(COMPOSE_COLLECTOR_OPENSEARCH).should.equal(committed)
})
