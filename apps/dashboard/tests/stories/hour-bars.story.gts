import type { PlayContext } from '@jig-ts/harnessed'

import HourBars from 'benchdog-dashboard/components/hour-bars'
import { HourBarsHarness } from '../harnesses/hour-bars.ts'

// A fixed day: 24 hours from 2026-12-08 15:00 UTC.
const START = 1796742000
const HOURS = [
  { bucket: START + 2 * 3600, count: 4, errors: 1 },
  { bucket: START + 3 * 3600, count: 2 },
  { bucket: START + 20 * 3600, count: 6, errors: 2 },
]
const MARKERS = [{ at: new Date((START + 20 * 3600 + 120) * 1000).toISOString(), label: 'flag.update' }]

// FR-2 and FR-4 of the console API data PRD: one bar for each hour, the errors in red, and a
// marker at the hour of a change.
export const story = {
  name: 'Dashboard/Hour bars',
  parameters: { order: 20 },
  harness: HourBarsHarness,
  play: async ({ env }: PlayContext<HourBarsHarness>) => {
    const chart = new HourBarsHarness(env)
    const bars = Array.from({ length: 24 }, () => 0)
    bars[2] = 4
    bars[3] = 2
    bars[20] = 6
    await chart.bars().should.eql(bars)
    await chart.errors().should.eql(bars.map((_, i) => (i === 2 ? 1 : i === 20 ? 2 : 0)))
    await chart.markers().should.eql(['20 flag.update'])
  },
}

export const template = <template>
  <div style="width: 340px">
    <HourBars @name="story" @label="Traces by hour" @hours={{HOURS}} @from={{START}} @count={{24}} @markers={{MARKERS}} />
  </div>
</template>
