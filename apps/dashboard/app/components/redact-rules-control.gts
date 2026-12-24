import Component from '@glimmer/component'
import { on } from '@ember/modifier'
import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import { Button } from '@ember-joinery/ember'

import { RuleRow } from '../observe.ts'
import RedactRuleFields from './redact-rule-fields.gts'

interface Signature {
  Element: HTMLDivElement
  Args: {
    value: RuleRow[] | null | undefined
    onChange: (rows: RuleRow[]) => void
    id?: string
    disabled?: boolean
    invalid?: boolean
    describedBy?: string
    /**
     * The route of a page with an inspector. With it, each rule is a read-only row with a link
     * that selects it (`?sel=<n>`), and the page shows the fields of the selected rule.
     */
    route?: string
    /** The position (from 1) of the selected rule, as text. */
    selected?: string
    /** Called with the position of a new rule, so the page selects it. */
    onSelect?: (n: string) => void
  }
}

const plusOne = (i: number) => i + 1
const position = (i: number) => String(i + 1)
const isSelected = (selected: string | undefined, i: number) => selected === String(i + 1)

/**
 * The redaction rules as rows (OBSERVE.md section 4.1): an id, a matcher (keys, detectors or a
 * pattern), the text of the matcher, and an action. The rules apply in this order. It is a
 * Formwright control: `<f.Field @for="rules" @control={{RedactRulesControl}}>`.
 */
export default class RedactRulesControl extends Component<Signature> {
  get rows(): RuleRow[] {
    return this.args.value ?? []
  }

  /** Each edit gives a new array, so the form checks the rules again. */
  changed = () => this.args.onChange([...this.rows])

  add = () => {
    this.args.onChange([...this.rows, new RuleRow(`rule-${this.rows.length + 1}`)])
    this.args.onSelect?.(String(this.rows.length + 1))
  }

  remove = (row: RuleRow) => this.args.onChange(this.rows.filter(r => r !== row))

  <template>
    <div class="bd-redact-rules" role="group" aria-label="Redaction rules" aria-describedby={{@describedBy}} ...attributes>
      {{#if this.rows.length}}
        <ol class="bd-rules">
          {{#if @route}}
            <li class="bd-redact-summary bd-redact-head" aria-hidden="true"><span></span><span>Rule</span><span>Matcher</span><span>Matches</span><span>Action</span></li>
          {{/if}}
          {{#each this.rows as |row i|}}
            {{#if @route}}
              <li class="bd-rule bd-redact-summary" data-test-redact-rule={{plusOne i}} data-selected={{if (isSelected @selected i) "true"}}>
                <span class="bd-rule-number" aria-hidden="true">{{plusOne i}}</span>
                <LinkTo @route={{@route}} @query={{hash sel=(position i)}} class="bd-mono" aria-label="Rule {{plusOne i}}: {{row.id}}">{{row.id}}</LinkTo>
                <span class="bd-mono">{{row.kind}}</span>
                <span class="bd-mono">{{row.value}}</span>
                <span><span class="bd-trust-tag" data-test-redact-action>{{row.action}}</span></span>
              </li>
            {{else}}
              <li class="bd-rule bd-redact-row" aria-label="Rule {{plusOne i}}">
                <span class="bd-rule-number" aria-hidden="true">{{plusOne i}}</span>
                <RedactRuleFields @row={{row}} @n={{plusOne i}} @disabled={{@disabled}} @onChange={{this.changed}} @onRemove={{this.remove}} />
              </li>
            {{/if}}
          {{/each}}
        </ol>
      {{else}}
        <p class="bd-muted">No redaction rules. The SDKs and the Collector send attributes as they are.</p>
      {{/if}}
      <Button @variant="outline" @size="sm" disabled={{@disabled}} {{on "click" this.add}}>Add a rule</Button>
    </div>
  </template>
}
