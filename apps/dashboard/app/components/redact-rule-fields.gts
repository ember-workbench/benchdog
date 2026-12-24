import Component from '@glimmer/component'
import { on } from '@ember/modifier'
import { Button } from '@ember-joinery/ember'

import { DETECTOR_NAMES } from '../observe.ts'
import type { MatcherKind, RedactAction, RuleRow } from '../observe.ts'

const KINDS: { kind: MatcherKind; label: string }[] = [
  { kind: 'keys', label: 'Keys' },
  { kind: 'detect', label: 'Detectors' },
  { kind: 'pattern', label: 'Pattern' },
]
const ACTIONS: RedactAction[] = ['drop', 'mask', 'hash']

const PLACEHOLDER: Record<MatcherKind, string> = {
  keys: 'password, token',
  detect: DETECTOR_NAMES.slice(0, 3).join(', '),
  pattern: 'ORD-[0-9]{6}',
}

const eq = (a: unknown, b: unknown) => a === b
const placeholder = (kind: MatcherKind) => PLACEHOLDER[kind]

/**
 * The fields of one redaction rule: the id, the matcher, its text and the action, and a remove
 * button. `<RedactRulesControl>` shows them for each rule, and the Privacy page for the selected
 * rule in the inspector. `@n` is the position of the rule, from 1.
 */
export default class RedactRuleFields extends Component<{
  Args: {
    row: RuleRow
    n: number
    disabled?: boolean
    /** Called after each edit. The rows are tracked, so a list of them shows the edit anyway. */
    onChange?: () => void
    onRemove: (row: RuleRow) => void
  }
}> {
  setId = (event: Event) => {
    this.args.row.id = (event.target as HTMLInputElement).value
    this.args.onChange?.()
  }

  setKind = (event: Event) => {
    this.args.row.kind = (event.target as HTMLSelectElement).value as MatcherKind
    this.args.onChange?.()
  }

  setValue = (event: Event) => {
    this.args.row.value = (event.target as HTMLInputElement).value
    this.args.onChange?.()
  }

  setAction = (event: Event) => {
    this.args.row.action = (event.target as HTMLSelectElement).value as RedactAction
    this.args.onChange?.()
  }

  remove = () => this.args.onRemove(this.args.row)

  <template>
    <input class="bd-input bd-mono" aria-label="Id of rule {{@n}}" value={{@row.id}} disabled={{@disabled}} {{on "input" this.setId}} />
    <select class="bd-select" aria-label="Matcher of rule {{@n}}" disabled={{@disabled}} {{on "change" this.setKind}}>
      {{#each KINDS as |k|}}
        <option value={{k.kind}} selected={{eq k.kind @row.kind}}>{{k.label}}</option>
      {{/each}}
    </select>
    <input class="bd-input bd-mono" aria-label="Value of rule {{@n}}" placeholder={{placeholder @row.kind}} value={{@row.value}} disabled={{@disabled}} {{on "input" this.setValue}} />
    <select class="bd-select" aria-label="Action of rule {{@n}}" disabled={{@disabled}} {{on "change" this.setAction}}>
      {{#each ACTIONS as |a|}}
        <option value={{a}} selected={{eq a @row.action}}>{{a}}</option>
      {{/each}}
    </select>
    <Button @variant="ghost" @size="sm" aria-label="Remove rule {{@n}}" disabled={{@disabled}} {{on "click" this.remove}}>Remove</Button>
  </template>
}
