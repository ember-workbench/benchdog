import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import { on } from '@ember/modifier'
import { fn } from '@ember/helper'
import { Alert, Badge, Button, Checkbox, Input } from '@ember-joinery/ember'
import type {
  MigrationAction,
  MigrationActionInput,
  MigrationAttest,
  MigrationDetail,
  Phase,
} from '@benchdog-ts/migrate'

import { gateLabel, isAttested, phaseLabel, refusalText, when } from '../migrate.ts'
import { MigrationRefused } from '../services/api.ts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

const AFTER_CUT_OVER: Phase[] = ['cut_over', 'soaking', 'cleanup_merged', 'contracted']

/** Why an action failed. A refusal of the phase machine shows in plain words. */
const problemOf = (e: unknown) => {
  if (e instanceof MigrationRefused) return refusalText(e.refusal, e.missing)
  return e instanceof Error ? e.message : String(e)
}

interface Signature {
  Args: {
    migration: MigrationDetail
    /** The action is done. The argument is the migration after it. */
    onChanged: (migration: MigrationDetail) => void
  }
}

const Title: TOC<{ Args: { next: MigrationDetail['next'] } }> = <template>
  <h2>
    {{#if @next}}
      Next phase: <span data-test-next-name>{{phaseLabel @next}}</span>
    {{else}}
      Next phase
    {{/if}}
  </h2>
</template>

const Gate: TOC<{ Args: { gate: MigrationNext['gates'][number] } }> = <template>
  <li class="bd-gate" data-open={{if @gate.open "true" "false"}} data-test-gate={{@gate.name}}>
    <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true">
      {{#if @gate.open}}<path d="M4 10.5 8 14l8-8" />{{else}}<path d="M10 3.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13" />{{/if}}
    </svg>
    <span>{{@gate.label}}</span>
    <span class="bd-muted" data-test-gate-state>{{if @gate.open "Open" (if @gate.attested "You confirm it in the action" "Closed")}}</span>
  </li>
</template>

const Request: TOC<{ Args: { request: NonNullable<MigrationNext['request']> } }> = <template>
  <div class="bd-card-part" data-test-request>
    <p class="bd-request"><strong>{{@request.by}}</strong> asked for {{@request.to}} on {{@request.at}}.</p>
    {{#if @request.reason}}<p class="bd-request bd-muted">“{{@request.reason}}”</p>{{/if}}
    {{#if @request.own}}
      <p class="bd-request bd-empty" data-test-own-request>Another person must approve your request.</p>
    {{else if @request.canApprove}}{{else}}
      <p class="bd-request bd-empty">You need the approver role to approve.</p>
    {{/if}}
  </div>
</template>

const AttestReferences: TOC<{ Args: { panel: MigrationNext } }> = <template>
  <label class="bd-attest" data-test-attest-references>
    <span>References to the old columns</span>
    <Input
      type="number"
      min="0"
      step="1"
      class="bd-attest-number"
      data-test-reference-count
      @value={{@panel.referenceCount}}
      @onValueChange={{@panel.setReferenceCount}}
    />
    <span class="bd-muted">Search the code first. The approval sends this number.</span>
  </label>
</template>

const AttestClosed: TOC<{ Args: { panel: MigrationNext } }> = <template>
  <div class="bd-attest-checks" role="group" aria-label="Your statements" data-test-attest-closed>
    <label class="bd-level-row">
      <Checkbox @checked={{@panel.flagArchived}} @onCheckedChange={{@panel.setFlagArchived}} aria-label="The flag is archived" data-test-flag-archived />
      <span>The flag is archived</span>
    </label>
    <label class="bd-level-row">
      <Checkbox @checked={{@panel.scaffoldingRemoved}} @onCheckedChange={{@panel.setScaffoldingRemoved}} aria-label="The scaffolding is removed" data-test-scaffolding-removed />
      <span>The scaffolding is removed</span>
    </label>
  </div>
</template>

const RequestActions: TOC<{ Args: { panel: MigrationNext } }> = <template>
  {{#if @panel.request.canApprove}}
    <Button disabled={{@panel.busy}} data-test-approve {{on "click" (fn @panel.act "approve")}}>Approve</Button>
  {{/if}}
  {{#if @panel.operate}}
    <Button @variant="outline" disabled={{@panel.busy}} data-test-withdraw {{on "click" (fn @panel.act "withdraw")}}>Withdraw the request</Button>
  {{/if}}
</template>

const ForwardButton: TOC<{ Args: { panel: MigrationNext } }> = <template>
  {{#if @panel.m.needsApproval}}
    <Button disabled={{@panel.busy}} data-test-request-approval {{on "click" (fn @panel.act "request")}}>Request approval</Button>
  {{else}}
    <Button disabled={{@panel.busy}} data-test-advance {{on "click" (fn @panel.act "advance")}}>Advance to {{phaseLabel @panel.m.next}}</Button>
  {{/if}}
</template>

const ForwardActions: TOC<{ Args: { panel: MigrationNext } }> = <template>
  <div class="bd-actions" data-test-forward-actions>
    {{#if @panel.request}}
      <RequestActions @panel={{@panel}} />
    {{else if @panel.operate}}
      <ForwardButton @panel={{@panel}} />
    {{/if}}
  </div>
</template>

const Controls: TOC<{ Args: { panel: MigrationNext } }> = <template>
  <div class="bd-card-part bd-migration-controls">
    {{#if @panel.error}}
      <Alert @variant="destructive" data-test-error as |a|><a.Description>{{@panel.error}}</a.Description></Alert>
    {{/if}}
    <Input
      class="bd-reason"
      aria-label="Reason for the action"
      placeholder="Reason for your action"
      data-test-action-reason
      @value={{@panel.reason}}
      @onValueChange={{@panel.setReason}}
    />

    {{#if @panel.attestReferences}}
      <AttestReferences @panel={{@panel}} />
    {{/if}}
    {{#if @panel.attestClosed}}
      <AttestClosed @panel={{@panel}} />
    {{/if}}

    <ForwardActions @panel={{@panel}} />
  </div>
</template>

const Ramp: TOC<{ Args: { panel: MigrationNext } }> = <template>
  <div class="bd-card-part" data-test-ramp>
    <p class="bd-part-title">Read ramp <span class="bd-muted" data-test-read-percent>{{@panel.m.readPercent}}% of the reads use the new side.</span></p>
    <div class="bd-actions">
      {{#each @panel.rampSteps as |step|}}
        <Button
          @variant={{if step.current "default" "outline"}}
          @size="sm"
          disabled={{@panel.busy}}
          aria-pressed={{if step.current "true" "false"}}
          data-test-ramp-step={{step.percent}}
          {{on "click" (fn @panel.ramp step.percent)}}
        >{{step.percent}}%</Button>
      {{/each}}
    </div>
  </div>
</template>

const StatusButton: TOC<{ Args: { panel: MigrationNext } }> = <template>
  {{#if @panel.active}}
    <Button @variant="outline" @size="sm" disabled={{@panel.busy}} data-test-pause {{on "click" (fn @panel.act "pause")}}>Pause</Button>
  {{else if (isPaused @panel.m.status)}}
    <Button @variant="outline" @size="sm" disabled={{@panel.busy}} data-test-resume {{on "click" (fn @panel.act "resume")}}>Resume</Button>
  {{else}}
    <Button @variant="outline" @size="sm" disabled={{@panel.busy}} data-test-retry {{on "click" (fn @panel.act "retry")}}>Retry</Button>
  {{/if}}
</template>

const RollbackConfirm: TOC<{ Args: { panel: MigrationNext } }> = <template>
  <div class="bd-confirm" role="group" aria-label="Confirm the rollback" data-test-rollback-confirm>
    <p>A rollback ends this migration. The app uses only the old side again. You cannot undo it.</p>
    <div class="bd-actions">
      <Button @variant="destructive" @size="sm" disabled={{@panel.busy}} data-test-rollback-yes {{on "click" (fn @panel.act "rollback")}}>Roll back the migration</Button>
      <Button @variant="outline" @size="sm" data-test-rollback-no {{on "click" @panel.cancelRollback}}>Keep the migration</Button>
    </div>
  </div>
</template>

const OtherActions: TOC<{ Args: { panel: MigrationNext } }> = <template>
  <div class="bd-actions">
    {{#if @panel.backfilling}}
      <Button @variant="outline" @size="sm" disabled={{@panel.busy}} data-test-backfill {{on "click" (fn @panel.act "backfill")}}>Start backfill</Button>
    {{/if}}
    <Button @variant="outline" @size="sm" disabled={{@panel.busy}} data-test-verify {{on "click" (fn @panel.verify "forward")}}>Run verify</Button>
    {{#if @panel.reverseVerify}}
      <Button @variant="outline" @size="sm" disabled={{@panel.busy}} data-test-verify-reverse {{on "click" (fn @panel.verify "reverse")}}>Run reverse verify</Button>
    {{/if}}
    <StatusButton @panel={{@panel}} />
    {{#each @panel.retreats as |retreat|}}
      <Button @variant="outline" @size="sm" disabled={{@panel.busy}} data-test-retreat={{retreat.phase}} {{on "click" (fn @panel.retreat retreat.phase)}}>Retreat to {{retreat.label}}</Button>
    {{/each}}
    {{#if @panel.m.canRollback}}
      {{#unless @panel.confirmRollback}}
        <Button @variant="destructive" @size="sm" disabled={{@panel.busy}} data-test-rollback {{on "click" @panel.askRollback}}>Roll back</Button>
      {{/unless}}
    {{/if}}
  </div>
</template>

const Operate: TOC<{ Args: { panel: MigrationNext } }> = <template>
  {{#if @panel.ramping}}
    <Ramp @panel={{@panel}} />
  {{/if}}

  <div class="bd-card-part" data-test-operate>
    <p class="bd-part-title">Other actions</p>
    <OtherActions @panel={{@panel}} />
    {{#if @panel.confirmRollback}}
      <RollbackConfirm @panel={{@panel}} />
    {{/if}}
  </div>
</template>

/** The gates of the next phase, the request for approval, and the actions. */
const NextPhase: TOC<{ Args: { panel: MigrationNext } }> = <template>
  <div class="bd-card-part">
    <ul class="bd-gates" aria-label="Gates">
      {{#each @panel.gates as |gate|}}
        <Gate @gate={{gate}} />
      {{/each}}
    </ul>
  </div>

  {{#if @panel.request}}
    <Request @request={{@panel.request}} />
  {{/if}}

  {{#if @panel.canAct}}
    <Controls @panel={{@panel}} />

    {{#if @panel.operate}}
      <Operate @panel={{@panel}} />
    {{/if}}
  {{else}}
    <p class="bd-card-foot bd-empty" data-test-read-only>You need the editor role to change this migration.</p>
  {{/if}}
</template>

/**
 * The next phase of a migration: its gates as a checklist, the request for approval, and the
 * actions. Each action needs a reason. A refusal of the phase machine shows in plain words.
 */
export default class MigrationNext extends Component<Signature> {
  @service declare api: ApiService
  @service declare session: SessionService

  @tracked reason = ''
  @tracked error = ''
  @tracked busy = false
  @tracked confirmRollback = false
  @tracked referenceCount = ''
  @tracked flagArchived = false
  @tracked scaffoldingRemoved = false

  get m() {
    return this.args.migration
  }

  get gates() {
    return this.m.gates.map(gate => ({
      name: gate.name,
      label: gateLabel(gate.name),
      open: gate.open,
      // The API cannot know this gate before the action: the person states it in the action.
      attested: !gate.open && isAttested(gate.name),
    }))
  }

  get request() {
    const request = this.m.pendingRequest
    if (!request) return null
    const own = request.by === this.session.me?.user.id
    return {
      ...request,
      at: when(request.at),
      to: phaseLabel(request.to),
      own,
      canApprove: this.m.permissions.approve && !own,
    }
  }

  get operate() {
    return this.m.permissions.operate
  }

  /** The reason field shows when the user can do one action or more. */
  get canAct() {
    return this.m.next !== null && (this.operate || this.request?.canApprove === true)
  }

  get active() {
    return this.m.status === 'active'
  }

  get ramping() {
    return this.m.phase === 'reads_ramping'
  }

  get rampSteps() {
    return this.m.ramp.map(percent => ({ percent, current: percent === this.m.readPercent }))
  }

  get backfilling() {
    return this.m.phase === 'backfilling'
  }

  get reverseVerify() {
    return AFTER_CUT_OVER.includes(this.m.phase)
  }

  get retreats() {
    return this.m.retreats.map(phase => ({ phase, label: phaseLabel(phase) }))
  }

  get attestReferences() {
    return this.m.next === 'cleanup_merged'
  }

  get attestClosed() {
    return this.m.next === 'closed'
  }

  /** The facts that the person states, for the action that takes the next phase. */
  get attest(): MigrationAttest | undefined {
    if (this.attestReferences) {
      const count = Number(this.referenceCount)
      return this.referenceCount.trim() !== '' && Number.isInteger(count) && count >= 0
        ? { referenceCount: count }
        : undefined
    }
    if (this.attestClosed)
      return { flagArchived: this.flagArchived, scaffoldingRemoved: this.scaffoldingRemoved }
    return undefined
  }

  setReason = (value: string) => (this.reason = value)
  setReferenceCount = (value: string) => (this.referenceCount = value)
  setFlagArchived = (checked: boolean | 'indeterminate') => (this.flagArchived = checked === true)
  setScaffoldingRemoved = (checked: boolean | 'indeterminate') =>
    (this.scaffoldingRemoved = checked === true)

  /** An action with no fields of its own. The click event of the button is not a field. */
  act = (action: MigrationAction) => this.send(action)

  send = async (action: MigrationAction, extra: Partial<MigrationActionInput> = {}) => {
    this.error = ''
    if (!this.reason.trim()) {
      this.error = 'Say why, in the reason field.'
      return
    }
    const attest = action === 'advance' || action === 'approve' ? this.attest : undefined
    this.busy = true
    try {
      const changed = await this.api.migrationAction(this.m.id, {
        action,
        reason: this.reason.trim(),
        ...extra,
        ...(attest ? { attest } : {}),
      })
      this.reason = ''
      this.confirmRollback = false
      this.args.onChanged(changed)
    } catch (e) {
      this.error = problemOf(e)
    } finally {
      this.busy = false
    }
  }

  retreat = (to: Phase) => this.send('retreat', { to })
  ramp = (percent: number) => this.send('ramp', { percent })
  verify = (direction: 'forward' | 'reverse') => this.send('verify', { direction })

  askRollback = () => (this.confirmRollback = true)
  cancelRollback = () => (this.confirmRollback = false)

  <template>
    <section class="bd-card" aria-label="Next phase" data-test-next-phase>
      <div class="bd-card-head bd-card-head-row">
        <Title @next={{this.m.next}} />
        {{#if this.m.needsApproval}}
          <Badge @variant="outline" data-test-needs-approval>Needs a second person</Badge>
        {{/if}}
      </div>

      {{#if this.m.next}}
        <NextPhase @panel={{this}} />
      {{else}}
        <p class="bd-card-part bd-empty" data-test-at-end>This migration is at its end. No action can change it.</p>
      {{/if}}
    </section>
  </template>
}

function isPaused(status: string): boolean {
  return status === 'paused'
}
