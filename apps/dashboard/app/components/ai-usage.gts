import type { TOC } from '@ember/component/template-only'
import type { AiModelUsage } from '@benchdog-ts/core'

import { nsText } from '../trace-model.ts'
import DataGrid from './data-grid.gts'

const usd = (n: unknown) => `$${Number(n).toFixed(4)}`
const model = (m: AiModelUsage) => `${m.provider} ${m.model}`
const calls = (m: AiModelUsage) => m.calls
const errors = (m: AiModelUsage) => m.errors
const input = (m: AiModelUsage) => m.inputTokens
const output = (m: AiModelUsage) => m.outputTokens
const cost = (m: AiModelUsage) => m.costUsd
const latency = (m: AiModelUsage) => m.meanDurationNs

/** The AI spans for each provider and model: calls, errors, tokens, cost and mean latency. */
const AiUsage: TOC<{ Element: HTMLElement; Args: { models: AiModelUsage[] } }> = <template>
  <section class="bd-card" role="region" aria-label="AI models" ...attributes>
    <DataGrid @label="AI models" @rows={{@models}} @rowId={{modelId}} as |g|>
      <g.Column @id="model" @at="title" @label="Model" @value={{model}} @sortable={{true}} @flex={{2}} @minSize={{160}}>
        <:cell as |c|><span>{{c.data.provider}} <span class="bd-mono">{{c.data.model}}</span></span></:cell>
      </g.Column>
      <g.Column @id="calls" @at="fact" @label="Calls" @value={{calls}} @sortable={{true}} @align="end" @minSize={{72}} />
      <g.Column @id="errors" @at="fact" @label="Errors" @value={{errors}} @sortable={{true}} @align="end" @minSize={{72}} />
      <g.Column @id="input" @at="fact" @label="Input tokens" @value={{input}} @sortable={{true}} @align="end" @minSize={{128}} />
      <g.Column @id="output" @at="fact" @label="Output tokens" @value={{output}} @sortable={{true}} @align="end" @minSize={{136}} />
      <g.Column @id="cost" @at="end" @label="Cost" @value={{cost}} @format={{usd}} @sortable={{true}} @align="end" @minSize={{80}} />
      <g.Column @id="latency" @at="fact" @label="Mean latency" @value={{latency}} @format={{nsText}} @sortable={{true}} @align="end" @minSize={{128}} />
    </DataGrid>
  </section>
</template>

function modelId(m: AiModelUsage) {
  return `${m.provider}/${m.model}`
}

export default AiUsage
