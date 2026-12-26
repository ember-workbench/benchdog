import type { PlayContext } from '@jig-ts/harnessed'
import type { AiModelUsage } from '@benchdog-ts/core'

import AiUsage from 'benchdog-dashboard/components/ai-usage'
import { AiUsageHarness } from '../harnesses/observe.ts'

const models: AiModelUsage[] = [
  {
    provider: 'anthropic',
    model: 'claude-sonnet-5-5',
    calls: 1280,
    errors: 4,
    inputTokens: 2_350_000,
    outputTokens: 410_000,
    costUsd: 13.2,
    meanDurationNs: 1_150_000_000,
  },
  {
    provider: 'openai',
    model: 'text-embedding-3-small',
    calls: 5400,
    errors: 0,
    inputTokens: 43_000,
    outputTokens: 0,
    costUsd: 0.00086,
    meanDurationNs: 48_000_000,
  },
]

export const story = {
  name: 'Observe/AI models',
  parameters: { order: 8 },
  harness: AiUsageHarness,
  play: async ({ env }: PlayContext<AiUsageHarness>) => {
    const view = new AiUsageHarness(env)
    await view
      .rows()
      .should.eql([
        'anthropic claude-sonnet-5-5 1280 4 2350000 410000 $13.2000 1.15 s',
        'openai text-embedding-3-small 5400 0 43000 0 $0.0009 48 ms',
      ])
    await view.grid('AI models').sortBy('Cost')
    await view.grid('AI models').column('cost').should.eql(['$0.0009', '$13.2000'])
  },
}

export const template = <template><AiUsage @models={{models}} /></template>
