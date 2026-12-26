import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import type { TOC } from '@ember/component/template-only'
import { on } from '@ember/modifier'
import { guidFor } from '@ember/object/internals'
import { Button, Input } from '@ember-joinery/ember'
import type { ControlSignature, FieldLayoutSignature } from '@ember-formwright/ember'

import type { ServingMode } from '../summary.ts'
import Segmented from './segmented.gts'

const MODES: readonly { value: ServingMode; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'targeted', label: 'Targeted' },
  { value: 'everyone', label: 'Everyone' },
]

/** The control and its errors. The heading of the card is the name of the control. */
export const ServingLayout: TOC<FieldLayoutSignature> = <template>
  <@parts.Control as |control|>{{yield control}}</@parts.Control>
  <@parts.Errors />
</template>

interface Extra {
  /** What the flag serves as it is saved. */
  saved?: ServingMode
  /** Who gets the flag with the choice, in plain words. */
  words?: string
  /** `true` in a protected environment: a second person can also approve the change to Off. */
  isProtected?: boolean
  /** Turns the flag off at once, with the reason (the kill switch). `true` when it is done. */
  onTurnOff?: (reason: string) => Promise<boolean>
  /** Asks a second person to turn the flag off. `true` when the request is sent. */
  onAskOff?: (reason: string) => Promise<boolean>
}

type Signature = ControlSignature<ServingMode, Extra>

/**
 * The one control for who gets a flag: Off, Targeted, Everyone. Targeted and Everyone are a value of
 * the gate form, which its save writes. Off is the kill switch: it asks for a reason here, and then
 * it does not wait for the save.
 */
export default class ServingControl extends Component<Signature> {
  @tracked asking = false
  @tracked reason = ''
  @tracked error = ''
  reasonId = `${guidFor(this)}-reason`

  get mode(): ServingMode {
    return this.asking ? 'off' : (this.args.value ?? 'targeted')
  }

  get options() {
    return MODES.map(mode => ({ ...mode, disabled: this.args.disabled }))
  }

  /** The choice is not the saved state: the save of the form writes it. */
  get isDraft() {
    return !this.asking && this.args.value !== this.args.saved
  }

  choose = (mode: string) => {
    if (this.args.disabled) return
    this.error = ''
    this.asking = mode === 'off' && this.args.saved !== 'off'
    if (!this.asking) this.args.onChange(mode as ServingMode)
  }

  cancel = () => {
    this.asking = false
    this.error = ''
  }

  setReason = (value: string) => (this.reason = value)

  async #send(work: ((reason: string) => Promise<boolean>) | undefined) {
    this.error = this.reason.trim() ? '' : 'Say why. It goes in the audit log.'
    if (this.error || !(await work?.(this.reason))) return
    this.reason = ''
    this.asking = false
  }

  turnOff = () => this.#send(this.args.onTurnOff)

  askOff = () => this.#send(this.args.onAskOff)

  /** The field is in the gate form. Enter must turn the flag off, and must not send the form. */
  sendOnEnter = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    void (this.args.isProtected ? this.askOff() : this.turnOff())
  }

  <template>
    <div class="bd-serving-box">
    <Segmented
      id={{@id}}
      class="bd-serving-control"
      aria-label="Who gets this flag"
      aria-describedby="{{@id}}-words"
      data-test-serving
      @value={{this.mode}}
      @options={{this.options}}
      @onChange={{this.choose}}
    />
    {{#if this.asking}}
      <div class="bd-serving-off" role="group" aria-label="Turn off the flag" data-test-serving-off>
        <p id="{{@id}}-words" data-test-serving-words>Nobody gets it. Benchdog asks for a reason and writes it to the audit log.</p>
        <label class="fw-label" for={{this.reasonId}}>Reason</label>
        <Input
          id={{this.reasonId}}
          placeholder="Why must the flag be off?"
          aria-invalid={{if this.error "true"}}
          aria-describedby="{{this.reasonId}}-error"
          data-test-off-reason
          @value={{this.reason}}
          @onValueChange={{this.setReason}}
          {{on "keydown" this.sendOnEnter}}
        />
        <p class="bd-serving-error" id="{{this.reasonId}}-error" role="alert" data-test-off-error>{{this.error}}</p>
        <div class="bd-form-actions">
          {{#if @isProtected}}
            <Button type="button" data-test-ask-off {{on "click" this.askOff}}>Send for approval</Button>
          {{/if}}
          <Button type="button" @variant="destructive" data-test-turn-off-now {{on "click" this.turnOff}}>{{if @isProtected "Turn off now" "Turn off"}}</Button>
          <Button type="button" @variant="outline" data-test-off-cancel {{on "click" this.cancel}}>Cancel</Button>
        </div>
        {{#if @isProtected}}
          <p class="bd-muted">"Turn off now" does not wait for a second person.</p>
        {{/if}}
      </div>
    {{else}}
      <p class="bd-serving-words" id="{{@id}}-words" data-test-serving-words>
        {{@words}}
        {{#if this.isDraft}}<strong data-test-serving-draft>Not saved yet.</strong>{{/if}}
      </p>
    {{/if}}
    </div>
  </template>
}
