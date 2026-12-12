import type { PlayContext } from '@jig-ts/harnessed'
import type { CodeLine } from '@benchdog-ts/core'

import CodeLineDetail from 'benchdog-dashboard/components/code-line-detail'
import { CodePageHarness } from '../harnesses/trace.ts'

const line: CodeLine = {
  line: 27,
  function: 'PaymentService#charge',
  service: 'shop-api',
  spans: 0,
  p95Ms: 0,
  errors: 38,
  issues: ['e3c1'],
  logs: { WARN: 2 },
  newestTraceId: '4bf92f3577b34da6a3ce929d0e0e4736',
  context: {
    start: 25,
    hit: 27,
    lines: ['  def charge(order)', '    Stripe::Charge.create(amount: order.total)', '  rescue Stripe::CardError => e', '    raise PaymentDeclined, e.code', '  end'],
  },
}
const hosts = {}
const code = {
  service: 'shop-api',
  release: '1.2',
  repositoryUrl: 'https://github.com/alder/shop',
  commit: '3f9a2c1d8e7b6a5c4d3e2f1a0b9c8d7e6f5a4b3c',
  pathMaps: [],
}

export const story = {
  name: 'Observe/Code line detail',
  parameters: { order: 15 },
  harness: CodePageHarness,
  play: async ({ env }: PlayContext<CodePageHarness>) => {
    const page = new CodePageHarness(env)
    await page.lineLinks().should.eql(['Issue · 38 events|/issues/e3c1', 'Newest trace|/traces/4bf92f3577b34da6a3ce929d0e0e4736'])
    await page.context().should.eql(['25', '26', '27 hit', '28', '29'])
  },
}

export const template = <template>
  <main style="max-width: 420px">
    <CodeLineDetail @file="app/services/payment_service.rb" @line={{line}} @releaseCode={{code}} @hosts={{hosts}} />
  </main>
</template>
