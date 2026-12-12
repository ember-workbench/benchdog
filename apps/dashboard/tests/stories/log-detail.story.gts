import type { PlayContext } from '@jig-ts/harnessed'

import LogDetail, { logMessage } from 'benchdog-dashboard/components/log-detail'
import { demoTraceLogs } from 'benchdog-dashboard/demo-trace'
import { LogsPageHarness } from '../harnesses/trace.ts'

const record = demoTraceLogs()[1]!
const code = {
  repositoryUrl: 'https://github.com/alder/shop',
  commit: '3f9a2c1d8e7b6a5c4d3e2f1a0b9c8d7e6f5a4b3c',
  pathMaps: [],
}

export const story = {
  name: 'Observe/Log detail',
  parameters: { order: 14 },
  harness: LogsPageHarness,
  play: async ({ env }: PlayContext<LogsPageHarness>) => {
    const logs = new LogsPageHarness(env)
    await logs.detailTitle().should.equal('Card declined for order 10481')
    await logs.writtenBy().should.equal('Written by PaymentService#charge app/services/payment_service.rb:26')
  },
}

export const template = <template>
  {{! The Logs page puts the message in the title of the inspector. }}
  <main style="max-width: 420px">
    <h2 class="bd-mono" data-test-log-title>{{logMessage record}}</h2>
    <LogDetail @record={{record}} @releaseCode={{code}} />
  </main>
</template>
