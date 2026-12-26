import type { TOC } from '@ember/component/template-only'
import { Alert } from '@ember-joinery/ember'

import GuardHealth from '../components/guard-health.gts'
import PageToolbar from '../components/page-toolbar.gts'
import type { GuardWithHealth } from '../services/api.ts'

const HealthPage: TOC<{ Args: { model: { guards: GuardWithHealth[]; kept: boolean } } }> = <template>
  <PageToolbar @title="Health" @sub="the guards of each rollout · a breach halts the rollout or rolls it back one step" />
  {{#if @model.kept}}
    <GuardHealth @guards={{@model.guards}} />
  {{else}}
    <Alert data-test-no-metrics as |a|>
      <a.Title>This backend does not keep metrics</a.Title>
      <a.Description>Give createAdminApi a metrics store (see the guide, Guarded rollouts).</a.Description>
    </Alert>
  {{/if}}
</template>

export default HealthPage
