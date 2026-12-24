import Component from '@glimmer/component'
import type Owner from '@ember/owner'
import { tracked } from '@glimmer/tracking'
import { fn } from '@ember/helper'
import { on } from '@ember/modifier'
import { Button, Input } from '@ember-joinery/ember'
import type { Flag, ScheduleStep } from '@benchdog-ts/core'

import { fullTime } from '../relative-time.ts'

/** What a step sets, in a few words: `on`, `off`, `100% of actors`, `on for everyone`. */
export function stepText(step: ScheduleStep): string {
  const { enabled, gates, fallthrough } = step.set
  const parts: string[] = []
  if (enabled !== undefined) parts.push(enabled ? 'on' : 'off')
  if (gates?.boolean !== undefined) parts.push(gates.boolean ? 'on for everyone' : 'not for everyone')
  if (gates?.percentageOfActors !== undefined) parts.push(`${gates.percentageOfActors}% of actors`)
  if (gates?.percentageOfTime !== undefined) parts.push(`${gates.percentageOfTime}% of the time`)
  if (fallthrough) parts.push('variation' in fallthrough ? `serve ${fallthrough.variation}` : 'a rollout')
  return parts.join(', ') || 'no change'
}

const KINDS = [
  { value: 'rollout', label: 'Roll out to a share of actors' },
  { value: 'on', label: 'Turn the flag on' },
  { value: 'off', label: 'Turn the flag off' },
]

const valueOf = (event: Event) => (event.target as HTMLInputElement).value
const eq = (a: unknown, b: unknown) => a === b

interface Signature {
  Args: {
    flag: Flag
    readonly: boolean
    onSave: (flag: Flag, reason: string) => Promise<void>
  }
}

/**
 * The schedule of a flag (FW-2, WI-10 of the console workspace PRD): the steps that wait, and a
 * form for a new step. It saves through the PUT of the flag. The scheduler applies each step at
 * its time (SPEC section 4).
 */
export default class ScheduleCard extends Component<Signature> {
  @tracked steps: ScheduleStep[]
  @tracked at = ''
  @tracked kind = 'rollout'
  @tracked percent = '100'
  @tracked reason = ''
  @tracked problems: string[] = []
  kinds = KINDS

  constructor(owner: Owner, args: Signature['Args']) {
    super(owner, args)
    this.steps = [...(args.flag.schedule ?? [])]
  }

  when = (step: ScheduleStep) => fullTime(step.at)
  text = (step: ScheduleStep) => stepText(step)

  setAt = (event: Event) => (this.at = valueOf(event))
  setKind = (event: Event) => (this.kind = valueOf(event))
  setPercent = (value: string) => (this.percent = value)
  setReason = (value: string) => (this.reason = value)

  /** Adds the step of the form to the list. The save writes the list. */
  add = () => {
    const at = Date.parse(this.at)
    const n = Number(this.percent)
    const found: string[] = []
    if (Number.isNaN(at)) found.push('Give the date and the time of the step.')
    if (this.kind === 'rollout' && (this.percent.trim() === '' || Number.isNaN(n) || n < 0 || n > 100))
      found.push('Use a number from 0 to 100.')
    this.problems = found
    if (found.length) return
    const set: ScheduleStep['set'] =
      this.kind === 'rollout' ? { gates: { percentageOfActors: n } } : { enabled: this.kind === 'on' }
    this.steps = [...this.steps, { at: new Date(at).toISOString(), set }].sort((a, b) =>
      a.at.localeCompare(b.at),
    )
    this.at = ''
  }

  remove = (step: ScheduleStep) => {
    this.steps = this.steps.filter(s => s !== step)
  }

  save = async () => {
    this.problems = this.reason.trim() ? [] : ['Say why you make this change. It goes in the audit log.']
    if (this.problems.length) return
    const { schedule: _schedule, ...rest } = this.args.flag
    await this.args.onSave({ ...rest, ...(this.steps.length ? { schedule: this.steps } : {}) }, this.reason)
  }

  <template>
    <section class="bd-card" aria-labelledby="bd-schedule-title" data-test-schedule>
      <div class="bd-card-head">
        <h2 id="bd-schedule-title" class="bd-eyebrow">Schedule</h2>
        <p class="bd-subtitle">Changes that the scheduler makes at their time. Each change goes in the audit log.</p>
      </div>
      <ol class="bd-card-part bd-steps">
        {{#each this.steps as |step i|}}
          <li data-test-step={{i}}>
            <span><strong>{{this.when step}}</strong> → {{this.text step}}</span>
            {{#unless @readonly}}
              <Button class="bd-icon-button" @variant="ghost" @size="icon-sm" type="button" aria-label="Remove the step at {{this.when step}}" data-test-remove-step {{on "click" (fn this.remove step)}}>
                <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" /></svg>
              </Button>
            {{/unless}}
          </li>
        {{else}}
          <li class="bd-muted" data-test-schedule-empty>No change waits.</li>
        {{/each}}
      </ol>
      {{#unless @readonly}}
        <div class="bd-card-part bd-step-form">
          <label class="bd-ref-setting">
            <span>When</span>
            <input class="jn-input" type="datetime-local" value={{this.at}} data-test-step-at {{on "change" this.setAt}} {{on "input" this.setAt}} />
          </label>
          <label class="bd-ref-setting">
            <span>Change</span>
            <select class="bd-select" data-test-step-kind {{on "change" this.setKind}}>
              {{#each this.kinds as |k|}}
                <option value={{k.value}} selected={{eq k.value this.kind}}>{{k.label}}</option>
              {{/each}}
            </select>
          </label>
          {{#if (eq this.kind "rollout")}}
            <label class="bd-ref-setting">
              <span>Percentage of actors</span>
              <Input type="number" min="0" max="100" data-test-step-percent @value={{this.percent}} @onValueChange={{this.setPercent}} />
            </label>
          {{/if}}
          <Button @variant="outline" type="button" data-test-add-step {{on "click" this.add}}>Add the step</Button>
        </div>
        {{#if this.problems.length}}
          <ul class="bd-problems" role="alert" data-test-schedule-problems>
            {{#each this.problems as |p|}}<li>{{p}}</li>{{/each}}
          </ul>
        {{/if}}
        <div class="bd-card-part bd-actions">
          <Input class="bd-grow" aria-label="Reason for the schedule change" placeholder="Why do you make this change?" data-test-schedule-reason @value={{this.reason}} @onValueChange={{this.setReason}} />
          <Button type="button" data-test-save-schedule {{on "click" this.save}}>Save schedule</Button>
        </div>
      {{/unless}}
    </section>
  </template>
}
