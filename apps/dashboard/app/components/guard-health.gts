import Component from '@glimmer/component'

import DataGrid from './data-grid.gts'
import type { GuardWithHealth } from '../services/api.ts'

const STATE = { breach: 'Breach', ok: 'OK', waiting: 'Waiting' } as const
const ACTION = { halt: 'Halt', rollback: 'Roll back' } as const

/** A mean with at most two decimals, or a dash. */
const show = (mean: number | null) => (mean === null ? '–' : String(Math.round(mean * 100) / 100))

const id = (g: GuardWithHealth) => g.id
const flag = (g: GuardWithHealth) => g.flag
const metric = (g: GuardWithHealth) => g.metric
const state = (g: GuardWithHealth) => STATE[g.health.state]
const variations = (g: GuardWithHealth) =>
  g.health.variations.length
    ? g.health.variations.map(v => `${v.variation} ${show(v.mean)}`).join(', ')
    : 'No samples'
const control = (g: GuardWithHealth) => `${g.health.control.variation} ${show(g.health.control.mean)}`
const onBreach = (g: GuardWithHealth) => ACTION[g.action]

interface Signature {
  Element: HTMLElement
  Args: { guards: GuardWithHealth[] }
}

/**
 * The guards of the rollouts: for each guard, the mean of its metric for each variation and for
 * the control since the last step, and its state.
 */
export default class GuardHealth extends Component<Signature> {
  <template>
    <section class="bd-card" role="region" aria-label="Guard health" ...attributes>
      {{#if @guards.length}}
        <DataGrid @label="Guards" @rows={{@guards}} @rowId={{id}} as |g|>
          <g.Column @id="guard" @at="title" @label="Guard" @value={{id}} @sortable={{true}} @minSize={{112}} @cellKind="cheap">
            <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
          </g.Column>
          <g.Column @id="flag" @at="meta" @label="Flag" @value={{flag}} @sortable={{true}} @flex={{2}} @minSize={{160}} @cellKind="cheap">
            <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
          </g.Column>
          <g.Column @id="metric" @at="fact" @label="Metric" @value={{metric}} @sortable={{true}} @flex={{2}} @minSize={{144}} @cellKind="cheap">
            <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
          </g.Column>
          <g.Column @id="state" @at="end" @label="State" @value={{state}} @sortable={{true}} />
          <g.Column @id="variations" @label="Variations" @value={{variations}} @minSize={{128}} />
          <g.Column @id="control" @label="Control" @value={{control}} @minSize={{112}} />
          <g.Column @id="action" @at="fact" @label="On a breach" @value={{onBreach}} @sortable={{true}} />
        </DataGrid>
      {{else}}
        <p class="bd-card-padded bd-muted" data-test-no-guards>No guards yet. Add one with PUT /environments/:env/guards/:id.</p>
      {{/if}}
    </section>
  </template>
}
