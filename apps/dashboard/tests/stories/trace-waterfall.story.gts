import type { PlayContext } from '@jig-ts/harnessed'
import type { SpanRecord } from '@benchdog-ts/core'

import TraceWaterfall from 'benchdog-dashboard/components/trace-waterfall'
import { TraceWaterfallHarness } from '../harnesses/observe.ts'

const TRACE = '0af7651916cd43dd8448eb211c80319c'

const span = (
  spanId: string,
  parentSpanId: string,
  name: string,
  serviceName: string,
  start: string,
  ms: number,
  extra: Partial<SpanRecord> = {},
): SpanRecord => ({
  timestamp: `2026-12-03T10:15:${start}000000Z`,
  traceId: TRACE,
  spanId,
  parentSpanId,
  name,
  kind: 'Internal',
  serviceName,
  durationNs: ms * 1e6,
  statusCode: 'Unset',
  statusMessage: '',
  attributes: {},
  resource: {},
  ...extra,
})

// A click in the browser, the API request, a database query and a model call.
const spans: SpanRecord[] = [
  span('a1', '', 'click [data-test-ask]', 'shop-web', '01.000', 1400),
  span('a2', 'a1', 'POST /api/answer', 'shop-api', '01.050', 1300, { kind: 'Server' }),
  span('a3', 'a2', 'SELECT products', 'shop-api', '01.080', 40, { kind: 'Client' }),
  span('a4', 'a2', 'chat claude-sonnet-5-5', 'shop-api', '01.150', 1150, {
    kind: 'Client',
    attributes: {
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'anthropic',
      'gen_ai.request.model': 'claude-sonnet-5-5',
      'gen_ai.usage.input_tokens': '1840',
      'gen_ai.usage.output_tokens': '312',
      'benchdog.gen_ai.cost_usd': '0.010200',
    },
  }),
]

export const story = {
  name: 'Observe/Trace waterfall',
  parameters: { order: 7 },
  harness: TraceWaterfallHarness,
  play: async ({ env }: PlayContext<TraceWaterfallHarness>) => {
    const view = new TraceWaterfallHarness(env)
    await view
      .rows()
      .should.eql([
        'click [data-test-ask] shop-web 1.4 s',
        '.POST /api/answer shop-api 1.3 s',
        '..SELECT products shop-api 40 ms',
        '..chat claude-sonnet-5-5 shop-api claude-sonnet-5-5 · 1840 in / 312 out · $0.010200 1.15 s',
      ])
    // FR-18: beside a replay, the span at the playhead has a highlight.
    await view.atPlayhead().should.equal('chat claude-sonnet-5-5')
  },
}

export const template = <template><TraceWaterfall @spans={{spans}} @current="a4" /></template>
