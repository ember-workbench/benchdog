import Component from '@glimmer/component'
import type Owner from '@ember/owner'
import { tracked } from '@glimmer/tracking'
import { fn } from '@ember/helper'
import { on } from '@ember/modifier'
import { guidFor } from '@ember/object/internals'
import { Button, Input } from '@ember-joinery/ember'
import type { Flag, Json } from '@benchdog-ts/core'

/** A variation as the card holds it: the value is JSON text. */
class VariationDraft {
  @tracked key: string
  @tracked value: string
  constructor(key: string, value: string) {
    this.key = key
    this.value = value
  }
}

const parse = (text: string): { ok: true; value: Json } | { ok: false } => {
  try {
    return { ok: true, value: JSON.parse(text) as Json }
  } catch {
    return { ok: false }
  }
}

const keyProblems = (keys: string[]): string[] => {
  const found: string[] = []
  if (keys.some(k => !k)) found.push('Each variation needs a key.')
  if (new Set(keys).size !== keys.length) found.push('Each variation needs its own key.')
  return found
}

interface Signature {
  Args: {
    flag: Flag
    readonly: boolean
    onSave: (flag: Flag, reason: string) => Promise<void>
  }
}

/**
 * The variations of a flag and its off variation (FW-2, WI-10 of the console workspace PRD). It
 * saves through the PUT of the flag, as the other forms of the page do. Each value is JSON.
 */
export default class VariationsCard extends Component<Signature> {
  @tracked rows: VariationDraft[]
  /** The rows of the off value and the on value. `undefined` when no row has the key. */
  @tracked off: VariationDraft | undefined
  @tracked on: VariationDraft | undefined
  @tracked reason = ''
  @tracked problems: string[] = []
  name = guidFor(this)

  constructor(owner: Owner, args: Signature['Args']) {
    super(owner, args)
    this.rows = (args.flag.variations ?? []).map(v => new VariationDraft(v.key, JSON.stringify(v.value)))
    const row = (key: string | undefined, i: number) =>
      key === undefined ? this.rows[i] : this.rows.find(r => r.key === key)
    this.off = row(args.flag.offVariation, 0)
    this.on = row(args.flag.onVariation, 1)
  }

  add = () => {
    const row = new VariationDraft('', '')
    this.rows = [...this.rows, row]
    // The first variation is the off value and the on value, until the user chooses.
    if (this.rows.length > 1) return
    this.off = row
    this.on = row
  }

  remove = (row: VariationDraft) => {
    this.rows = this.rows.filter(r => r !== row)
  }

  setKey = (row: VariationDraft, key: string) => (row.key = key)

  setValue = (row: VariationDraft, value: string) => (row.value = value)
  setOff = (row: VariationDraft) => (this.off = row)
  setOn = (row: VariationDraft) => (this.on = row)
  isOn = (row: VariationDraft) => row === this.on
  setReason = (reason: string) => (this.reason = reason)
  isOff = (row: VariationDraft) => row === this.off

  save = async () => {
    const keys = this.rows.map(r => r.key.trim())
    const found = keyProblems(keys)
    const variations = this.rows.map(r => {
      const parsed = parse(r.value)
      if (!parsed.ok) found.push(`The value of ${r.key || 'a variation'} is not JSON. Put a string in quotes.`)
      return { key: r.key.trim(), value: parsed.ok ? parsed.value : null }
    })
    if (!this.reason.trim()) found.push('Say why you make this change. It goes in the audit log.')
    const has = (row: VariationDraft | undefined) => row !== undefined && this.rows.includes(row)
    if (variations.length && !(has(this.off) && has(this.on)))
      found.push('Choose the on value and the off value.')
    this.problems = found
    if (found.length) return
    const { variations: _v, offVariation: _o, onVariation: _n, ...rest } = this.args.flag
    const flag: Flag = {
      ...rest,
      ...(variations.length ? { variations, offVariation: this.off!.key.trim(), onVariation: this.on!.key.trim() } : {}),
    }
    await this.args.onSave(flag, this.reason)
  }

  <template>
    <section class="bd-card" aria-labelledby="bd-variations-title" data-test-variations>
      <div class="bd-card-head">
        <h2 id="bd-variations-title" class="bd-eyebrow">Variations</h2>
        <p class="bd-subtitle">The values that the flag can serve. The on value is for an actor that a gate lets in. The off value is for all other actors.</p>
      </div>
      <fieldset class="bd-card-part bd-fieldset-plain" disabled={{@readonly}}>
        <legend class="bd-visually-hidden">Variations</legend>
        {{#each this.rows as |row i|}}
          <div class="bd-variation-row" data-test-variation={{i}}>
            <Input
              class="bd-mono"
              aria-label="Key of variation {{i}}"
              placeholder="key"
              spellcheck="false"
              data-test-variation-key
              @value={{row.key}}
              @onValueChange={{fn this.setKey row}}
            />
            <Input
              class="bd-mono"
              aria-label="JSON value of variation {{i}}"
              placeholder={{"\"value\""}}
              spellcheck="false"
              data-test-variation-value
              @value={{row.value}}
              @onValueChange={{fn this.setValue row}}
            />
            <label class="bd-off-variation">
              <input type="radio" name="{{this.name}}-on" checked={{this.isOn row}} data-test-on-variation {{on "change" (fn this.setOn row)}} />
              on value
            </label>
            <label class="bd-off-variation">
              <input type="radio" name="{{this.name}}-off" checked={{this.isOff row}} data-test-off-variation {{on "change" (fn this.setOff row)}} />
              off value
            </label>
            {{#unless @readonly}}
              <Button class="bd-icon-button" @variant="ghost" @size="icon-sm" type="button" aria-label="Remove variation {{i}}" data-test-remove-variation {{on "click" (fn this.remove row)}}>
                <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" /></svg>
              </Button>
            {{/unless}}
          </div>
        {{else}}
          <p class="bd-muted" data-test-variations-empty>No variations. A boolean flag serves on and off.</p>
        {{/each}}
      </fieldset>
      {{#if this.problems.length}}
        <ul class="bd-problems" role="alert" data-test-variations-problems>
          {{#each this.problems as |p|}}<li>{{p}}</li>{{/each}}
        </ul>
      {{/if}}
      {{#unless @readonly}}
        <div class="bd-card-part bd-actions">
          <Button @variant="outline" type="button" data-test-add-variation {{on "click" this.add}}>Add a variation</Button>
          <Input class="bd-grow" aria-label="Reason for the variations change" placeholder="Why do you make this change?" data-test-variations-reason @value={{this.reason}} @onValueChange={{this.setReason}} />
          <Button type="button" data-test-save-variations {{on "click" this.save}}>Save variations</Button>
        </div>
      {{/unless}}
    </section>
  </template>
}
