import type { PlayContext } from '@jig-ts/harnessed'

import IssueEventView from 'benchdog-dashboard/components/issue-event'
import type { IssueEventDetail } from 'benchdog-dashboard/services/api'
import { IssueEventHarness } from '../harnesses/observe.ts'

const TRACE = '0af7651916cd43dd8448eb211c80319c'

const event: IssueEventDetail = {
  timestamp: '2026-12-03T10:15:02.120000000Z',
  traceId: TRACE,
  spanId: 'b7ad6b7169203331',
  serviceName: 'shop-web',
  release: '1.4.2',
  path: '/cart',
  type: 'TypeError',
  message: "Cannot read properties of undefined (reading 'id')",
  stack: [
    "TypeError: Cannot read properties of undefined (reading 'id')",
    '    at renderCart (src/cart.ts:10:3)',
    '    at flush (node_modules/rsvp/dist/rsvp.js:120:7)',
  ].join('\n'),
  breadcrumbs: ['navigate /cart', 'click [data-test-pay]', 'POST /api/checkout 500'],
  replayId: '',
  userId: 'user:48213',
  browser: 'Safari 18',
  code: null,
  frames: [],
  releaseCode: null,
  causes: [],
  spans: [
    {
      timestamp: '2026-12-03T10:15:01.900000000Z',
      traceId: TRACE,
      spanId: 'a1',
      parentSpanId: '',
      name: 'click [data-test-pay]',
      kind: 'Internal',
      serviceName: 'shop-web',
      durationNs: 240_000_000,
      statusCode: 'Unset',
      statusMessage: '',
      attributes: {},
      resource: {},
    },
    {
      timestamp: '2026-12-03T10:15:01.950000000Z',
      traceId: TRACE,
      spanId: 'b7ad6b7169203331',
      parentSpanId: 'a1',
      name: 'POST /api/checkout',
      kind: 'Server',
      serviceName: 'shop-api',
      durationNs: 150_500_000,
      statusCode: 'Error',
      statusMessage: 'boom',
      attributes: {},
      resource: {},
    },
  ],
  logs: [
    {
      timestamp: '2026-12-03T10:15:02.010000000Z',
      traceId: TRACE,
      spanId: 'b7ad6b7169203331',
      severityText: 'ERROR',
      severityNumber: 17,
      serviceName: 'shop-api',
      body: 'Payment failed',
      eventName: '',
      attributes: {},
      resource: {},
    },
  ],
}

export const story = {
  name: 'Observe/Issue event',
  parameters: { order: 6 },
  harness: IssueEventHarness,
  play: async ({ env }: PlayContext<IssueEventHarness>) => {
    const view = new IssueEventHarness(env)
    await view
      .stack()
      .should.eql([
        "TypeError: Cannot read properties of undefined (reading 'id')",
        '    at renderCart (src/cart.ts:10:3)',
        '    at flush (node_modules/rsvp/dist/rsvp.js:120:7)',
      ])
    await view
      .breadcrumbs()
      .should.eql(['navigate /cart', 'click [data-test-pay]', 'POST /api/checkout 500'])
    await view
      .spans()
      .should.eql([
        'click [data-test-pay] shop-web 240.0 ms Unset',
        'POST /api/checkout shop-api 150.5 ms Error',
      ])
    await view.logs().should.eql(['ERROR Payment failed'])
  },
}

export const template = <template><IssueEventView @event={{event}} /></template>
