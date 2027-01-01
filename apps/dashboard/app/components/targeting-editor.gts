import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { on } from '@ember/modifier'
import { fn } from '@ember/helper'
import { Button, Input } from '@ember-joinery/ember'
import type { Flag, Gates, Rule, Serve } from '@benchdog-ts/core'

import ExpressionEditor from './expression-editor.gts'
import { Condition, Group, fromExpression, problems, toExpression } from '../expression-model.ts'
import { inWords } from '../summary.ts'
import type { Node } from '../expression-model.ts'

/** A rule as the editor holds it. */
class RuleDraft {
  @tracked id: string
  @tracked expression: Node | null
  @tracked serve: Serve
  /** Does the row show the editor of the rule? */
  @tracked open: boolean
  constructor(id: string, expression: Node | null, serve: Serve, open = false) {
    this.id = id
    this.expression = expression
    this.serve = serve
    this.open = open
  }
}

/** The expression gate and the rules of a flag, as the editor holds them. */
class Targeting {
  @tracked expression: Node | null
  @tracked rules: RuleDraft[]
  @tracked reason = ''
  /** The problems that the last save found. */
  @tracked shown: string[] = []

  constructor(flag: Flag) {
    const e = flag.gates?.expression
    this.expression = e === undefined || e === null ? null : fromExpression(e)
    this.rules = (flag.rules ?? []).map(
      r => new RuleDraft(r.id, fromExpression(r.expression), r.serve),
    )
  }

  problems(): string[] {
    const found = new Set(problems(this.expression))
    const ids = this.rules.map(r => r.id.trim())
    if (ids.some(id => !id)) found.add('Each rule needs an id.')
    if (new Set(ids).size !== ids.length) found.add('Each rule needs its own id.')
    for (const rule of this.rules) {
      if (!rule.expression) found.add('Each rule needs a condition.')
      for (const p of problems(rule.expression)) found.add(p)
    }
    if (!this.reason.trim()) found.add('Say why you make this change. It goes in the audit log.')
    return [...found]
  }

  /** The flag with this expression gate and these rules. Other fields stay as they are. */
  apply(flag: Flag): Flag {
    const gates: Gates = { ...flag.gates }
    if (this.expression) gates.expression = toExpression(this.expression)
    else delete gates.expression
    const rules: Rule[] = this.rules.map(r => ({
      id: r.id.trim(),
      expression: toExpression(r.expression!),
      serve: r.serve,
    }))
    const { gates: _gates, rules: _rules, ...rest } = flag
    return {
      ...rest,
      ...(Object.keys(gates).length ? { gates } : {}),
      ...(rules.length ? { rules } : {}),
    }
  }
}

const rollout = (serve: Serve) =>
  'rollout' in serve ? serve.rollout.map(r => `${r.variation} ${r.weight}%`).join(', ') : ''
const eq = (a: unknown, b: unknown) => a === b
const isRollout = (serve: Serve) => 'rollout' in serve
const first = (i: number) => i === 0
const words = (node: Node | null) => (node ? inWords(node) : 'No conditions.')
const plusOne = (i: number) => i + 1
const negate = (value: boolean) => !value

interface Signature {
  Args: {
    flag: Flag
    segments: string[]
    readonly: boolean
    onSave: (flag: Flag, reason: string) => Promise<void>
  }
}

const MoveButtons: TOC<{ Args: { editor: TargetingEditor; rule: RuleDraft; index: number } }> = <template>
  <span class="bd-rule-move">
    <Button class="bd-icon-button" @variant="ghost" @size="icon-sm" aria-label="Move rule {{@rule.id}} up" disabled={{first @index}} data-test-move-up {{on "click" (fn @editor.move @index -1)}}>
      <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 12 5-5 5 5" /></svg>
    </Button>
    <Button class="bd-icon-button" @variant="ghost" @size="icon-sm" aria-label="Move rule {{@rule.id}} down" disabled={{@editor.isLast @index}} data-test-move-down {{on "click" (fn @editor.move @index 1)}}>
      <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 8 5 5 5-5" /></svg>
    </Button>
  </span>
</template>

const RuleServes: TOC<{ Args: { editor: TargetingEditor; serve: Serve } }> = <template>
  <span class="bd-rule-serves">
    <span class="bd-muted">serves</span>
    {{#if (isRollout @serve)}}
      <code class="bd-rollout" data-test-rollout title="Edit a rollout through the API or the CLI.">Rollout: {{rollout @serve}}</code>
    {{else}}
      <span class="bd-pill" data-tone={{@editor.tone (@editor.servedKey @serve)}} data-test-rule-serves>{{@editor.servedKey @serve}}</span>
    {{/if}}
  </span>
</template>

const RuleToggle: TOC<{ Args: { editor: TargetingEditor; rule: RuleDraft; readonly: boolean } }> = <template>
  <span class="bd-segmented bd-rule-toggle" role="group" aria-label="Rule {{@rule.id}}">
    <button type="button" aria-pressed={{if @rule.open "false" "true"}} data-test-view-rule {{on "click" (fn @editor.setOpen @rule false)}}>View</button>
    <button
      type="button"
      aria-pressed={{if @rule.open "true" "false"}}
      aria-expanded={{if @rule.open "true" "false"}}
      data-test-edit-rule
      {{on "click" (fn @editor.setOpen @rule (negate @rule.open))}}
    >{{if @readonly "Details" "Edit"}}</button>
  </span>
</template>

const RuleRow: TOC<{
  Args: {
    editor: TargetingEditor
    rule: RuleDraft
    index: number
    readonly: boolean
  }
}> = <template>
  <div class="bd-rule-row">
    {{#unless @readonly}}
      <MoveButtons @editor={{@editor}} @rule={{@rule}} @index={{@index}} />
    {{/unless}}
    <span class="bd-rule-number" aria-hidden="true">{{plusOne @index}}</span>
    <div class="bd-rule-text">
      <div class="bd-mono bd-rule-name" data-test-rule-name>{{@rule.id}}</div>
      <div class="bd-muted" data-test-rule-words>{{words @rule.expression}}</div>
    </div>
    <RuleServes @editor={{@editor}} @serve={{@rule.serve}} />
    <RuleToggle @editor={{@editor}} @rule={{@rule}} @readonly={{@readonly}} />
    {{#unless @readonly}}
      <Button class="bd-icon-button" @variant="ghost" @size="icon-sm" aria-label="Remove rule {{@rule.id}}" data-test-remove-rule {{on "click" (fn @editor.removeRule @rule)}}>
        <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" /></svg>
      </Button>
    {{/unless}}
  </div>
</template>

const ServeSelect: TOC<{ Args: { editor: TargetingEditor; rule: RuleDraft } }> = <template>
  <label class="bd-ref-setting">
    <span>Serves</span>
    <select class="bd-select" data-test-serve {{on "change" (fn @editor.setServe @rule)}}>
      {{#each (@editor.serveOptions @rule.serve) as |key|}}
        <option value={{key}} selected={{eq (@editor.servedKey @rule.serve) key}}>{{key}}</option>
      {{/each}}
    </select>
  </label>
</template>

const RuleEditor: TOC<{
  Args: {
    editor: TargetingEditor
    rule: RuleDraft
    segments: string[]
    readonly: boolean
  }
}> = <template>
  <fieldset class="bd-fieldset bd-rule-editor" disabled={{@readonly}}>
    <ExpressionEditor
      @root={{@rule.expression}}
      @onChange={{fn @editor.setRuleExpression @rule}}
      @segments={{@segments}}
      @readonly={{@readonly}}
      @empty="This rule has no conditions."
    >
      <:title>
        <div class="bd-rule-fields">
          <label class="bd-ref-setting">
            <span>Name</span>
            <Input
              class="bd-mono bd-rule-id"
              spellcheck="false"
              data-test-rule-id
              @value={{@rule.id}}
              @onValueChange={{fn @editor.setId @rule}}
            />
          </label>
          {{#unless (isRollout @rule.serve)}}
            <ServeSelect @editor={{@editor}} @rule={{@rule}} />
          {{/unless}}
        </div>
      </:title>
    </ExpressionEditor>
  </fieldset>
</template>

const DefaultRule: TOC<{ Args: { editor: TargetingEditor } }> = <template>
  <li class="bd-rule bd-rule-row bd-rule-default" data-test-rule-default>
    <span class="bd-muted bd-rule-text">{{if @editor.model.rules.length "If no rule matches, the flag serves" "No rules. The flag serves"}}</span>
    {{#if (isRollout @editor.fallthrough)}}
      <code class="bd-rollout">Rollout: {{rollout @editor.fallthrough}}</code>
    {{else}}
      <span class="bd-pill" data-tone={{@editor.tone (@editor.servedKey @editor.fallthrough)}}>{{@editor.servedKey @editor.fallthrough}}</span>
    {{/if}}
  </li>
</template>

const Rules: TOC<{ Args: { editor: TargetingEditor; segments: string[]; readonly: boolean } }> = <template>
  <section class="bd-card" aria-labelledby="bd-rules-title">
    <div class="bd-card-head bd-card-head-row">
      <div>
        <h2 id="bd-rules-title">Rules</h2>
        <p class="bd-subtitle">Checked in order, after the gates. The first rule that matches gives the answer.</p>
      </div>
      {{#unless @readonly}}
        <Button @variant="outline" data-test-add-rule {{on "click" @editor.addRule}}>
          <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12" /></svg>
          Add a rule
        </Button>
      {{/unless}}
    </div>
    <ol class="bd-rules">
      {{#each @editor.model.rules as |rule i|}}
        <li class="bd-rule" data-test-rule={{i}}>
          <RuleRow @editor={{@editor}} @rule={{rule}} @index={{i}} @readonly={{@readonly}} />
          {{#if rule.open}}
            <RuleEditor @editor={{@editor}} @rule={{rule}} @segments={{@segments}} @readonly={{@readonly}} />
          {{/if}}
        </li>
      {{/each}}
      <DefaultRule @editor={{@editor}} />
    </ol>
  </section>
</template>

const Problems: TOC<{ Args: { problems: string[] } }> = <template>
  {{#if @problems.length}}
    <ul class="bd-problems" role="alert" data-test-problems>
      {{#each @problems as |p|}}<li>{{p}}</li>{{/each}}
    </ul>
  {{/if}}
</template>

const SaveBar: TOC<{ Args: { editor: TargetingEditor } }> = <template>
  <section class="bd-card bd-savebar" aria-label="Save the targeting">
    <label class="bd-savebar-reason bd-ref-setting">
      <span class="fw-label">Reason</span>
      <Input
        placeholder="Why do you make this change?"
        data-test-targeting-reason
        @value={{@editor.model.reason}}
        @onValueChange={{@editor.setReason}}
      />
    </label>
    <Button data-test-save-targeting {{on "click" @editor.save}}>Save targeting</Button>
  </section>
</template>

/** The expression gate and the ordered rules of a flag. One save writes both. */
export default class TargetingEditor extends Component<Signature> {
  #model: Targeting | undefined
  #modelFor: Flag | undefined

  /** The model. It is made again when the route loads a new version of the flag. */
  get model(): Targeting {
    if (this.#modelFor !== this.args.flag) {
      /* eslint-disable ember/no-side-effects -- only this getter reads the field: it is a cache */
      this.#model = new Targeting(this.args.flag)
      this.#modelFor = this.args.flag
      /* eslint-enable ember/no-side-effects */
    }
    return this.#model!
  }

  get variations(): string[] {
    return this.args.flag.variations?.map(v => v.key) ?? ['off', 'on']
  }

  /** The variation keys, and the current one if it is not one of them, so the select keeps it. */
  serveOptions = (serve: Serve) =>
    'variation' in serve && !this.variations.includes(serve.variation)
      ? [...this.variations, serve.variation]
      : this.variations

  servedKey = (serve: Serve) => ('variation' in serve ? serve.variation : '')

  setExpression = (root: Node | null) => (this.model.expression = root)
  setRuleExpression = (rule: RuleDraft, root: Node | null) => (rule.expression = root)
  setId = (rule: RuleDraft, id: string) => (rule.id = id)
  setServe = (rule: RuleDraft, event: Event) =>
    (rule.serve = { variation: (event.target as HTMLSelectElement).value })
  setReason = (reason: string) => (this.model.reason = reason)

  addRule = () => {
    const ids = new Set(this.model.rules.map(r => r.id))
    let n = 1
    while (ids.has(`rule-${n}`)) n++
    const serve = { variation: this.args.flag.onVariation ?? 'on' }
    const expression = new Group('All', [new Condition('', 'Equal', 'string', '')])
    this.model.rules = [...this.model.rules, new RuleDraft(`rule-${n}`, expression, serve, true)]
  }

  removeRule = (rule: RuleDraft) => {
    this.model.rules = this.model.rules.filter(r => r !== rule)
  }

  move = (from: number, by: number) => {
    const rules = [...this.model.rules]
    const [rule] = rules.splice(from, 1)
    rules.splice(from + by, 0, rule!)
    this.model.rules = rules
  }

  isLast = (i: number) => i === this.model.rules.length - 1

  setOpen = (rule: RuleDraft, open: boolean) => (rule.open = open)

  get off(): string {
    return this.args.flag.offVariation ?? 'off'
  }

  /** `off` for the off variation, `on` for each other variation: the colour of the pill. */
  tone = (key: string) => (key === this.off ? 'off' : 'on')

  /** What the flag serves when no rule matches: the fallthrough, else the off variation. */
  get fallthrough(): Serve {
    return this.args.flag.fallthrough ?? { variation: this.off }
  }

  save = async () => {
    const model = this.model
    model.shown = model.problems()
    if (model.shown.length) return
    await this.args.onSave(model.apply(this.args.flag), model.reason)
  }

  <template>
    <div class="bd-targeting" data-test-targeting>
      <section class="bd-card" data-test-expression-gate aria-labelledby="bd-gate-title">
        <fieldset class="bd-fieldset" disabled={{@readonly}}>
          <ExpressionEditor
            @root={{this.model.expression}}
            @onChange={{this.setExpression}}
            @segments={{@segments}}
            @readonly={{@readonly}}
            @empty="No expression gate."
          >
            <:title>
              <h2 id="bd-gate-title">Expression gate</h2>
              <p class="bd-subtitle">The flag is on for actors who match.</p>
            </:title>
          </ExpressionEditor>
        </fieldset>
      </section>

      <Rules @editor={{this}} @segments={{@segments}} @readonly={{@readonly}} />

      <Problems @problems={{this.model.shown}} />

      {{#unless @readonly}}
        <SaveBar @editor={{this}} />
      {{/unless}}
    </div>
  </template>
}
