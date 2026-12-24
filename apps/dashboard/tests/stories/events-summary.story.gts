import type { PlayContext } from '@jig-ts/harnessed'
import type { EventCount, EventsFile, RejectCount } from '@benchdog-ts/core'

import EventsSummary from 'benchdog-dashboard/components/events-summary'
import { EventsSummaryHarness } from '../harnesses/observe.ts'

const counts: EventCount[] = [
  { name: 'checkout.completed', bucket: '2026-12-02T00:00:00.000Z', count: 40 },
  { name: 'checkout.completed', bucket: '2026-12-03T00:00:00.000Z', count: 12 },
  { name: 'cart.viewed', bucket: '2026-12-03T00:00:00.000Z', count: 230 },
]
const rejects: RejectCount[] = [{ name: 'checkout.completed', reason: 'REQUIRED /total', count: 3 }]
const events: EventsFile = { events: { 'checkout.completed': {}, 'signup.started': {} } }

export const story = {
  name: 'Observe/Event summary',
  parameters: { order: 2 },
  harness: EventsSummaryHarness,
  play: async ({ env }: PlayContext<EventsSummaryHarness>) => {
    const summary = new EventsSummaryHarness(env)
    await summary
      .events()
      .should.eql([
        'cart.viewed 230 Not in the file',
        'checkout.completed 52 In the file',
        'signup.started 0 In the file',
      ])
    await summary.rejects().should.eql(['checkout.completed REQUIRED /total 3'])
    // WI-13: the count of each event on each of the 7 days.
    await summary
      .sparklines()
      .should.eql([
        'Last 7 days: 0, 0, 0, 0, 0, 230, 0',
        'Last 7 days: 0, 0, 0, 0, 40, 12, 0',
        'Last 7 days: 0, 0, 0, 0, 0, 0, 0',
      ])
  },
}

export const template = <template>
  <EventsSummary @counts={{counts}} @rejects={{rejects}} @events={{events}} @from="2026-11-28T00:00:00.000Z" />
</template>
