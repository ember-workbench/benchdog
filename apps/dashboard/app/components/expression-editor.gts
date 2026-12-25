import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { on } from '@ember/modifier'
import { fn } from '@ember/helper'
import { guidFor } from '@ember/object/internals'
import type { TOC } from '@ember/component/template-only'
import { Button, DropdownMenu, Input, Textarea } from '@ember-joinery/ember'

import {
  Condition,
  Group,
  OPERATORS,
  Percentage,
  Raw,
  SegmentRef,
  TimeCondition,
  fromExpression,
  problems,
  readJson,
  toExpression,
} from '../expression-model.ts'
import Segmented from './segmented.gts'
import { inWords } from '../summary.ts'
import type { Node, Operator, ValueType } from '../expression-model.ts'

type Kind = 'condition' | 'group' | 'segment' | 'percentage' | 'time'

const NAMES: Record<Operator, string> = {
  Equal: 'equals',
  NotEqual: 'does not equal',
  GreaterThan: 'is greater than',
  GreaterThanOrEqualTo: 'is at least',
  LessThan: 'is less than',
  LessThanOrEqualTo: 'is at most',
}
const OPERATOR_OPTIONS = OPERATORS.map(op => ({ op, label: NAMES[op] }))
const TYPES: ValueType[] = ['string', 'number', 'boolean']

/** A new, empty node of a kind. A new group starts with one condition. */
function make(kind: Kind, parentOp: 'All' | 'Any' = 'Any'): Node {
  switch (kind) {
    case 'condition':
      return new Condition('', 'Equal', 'string', '')
    case 'group':
      return new Group(parentOp === 'All' ? 'Any' : 'All', [make('condition')])
    case 'segment':
      return new SegmentRef('')
    case 'percentage':
      return new Percentage('flipper_id', '')
    case 'time':
      return new TimeCondition('GreaterThanOrEqualTo', '')
  }
}

const value = (event: Event) => (event.target as HTMLSelectElement).value
const eq = (a: unknown, b: unknown) => a === b
const childPath = (path: string, i: number) => `${path}.${i}`
const asGroup = (n: Node) => (n instanceof Group ? n : null)
const asCondition = (n: Node) => (n instanceof Condition ? n : null)
const asSegment = (n: Node) => (n instanceof SegmentRef ? n : null)
const asPercentage = (n: Node) => (n instanceof Percentage ? n : null)
const asTime = (n: Node) => (n instanceof TimeCondition ? n : null)
const asRaw = (n: Node) => (n instanceof Raw ? n : null)
const firstProblem = (raw: Raw) => problems(raw)[0]
/** The segment names, and the current name if it is not one of them, so the select keeps it. */
const segmentOptions = (names: string[], current: string) =>
  current && !names.includes(current) ? [...names, current] : names

/** The kinds of row that the "Add" menu makes. */
const KINDS: { kind: Kind; label: string; about: string }[] = [
  { kind: 'condition', label: 'Property', about: 'A value on the actor' },
  { kind: 'group', label: 'Group of conditions', about: 'All or any of a set' },
  { kind: 'segment', label: 'Segment', about: 'A saved audience' },
  { kind: 'percentage', label: 'Share of actors', about: 'A stable percentage' },
  { kind: 'time', label: 'Time', about: 'Before or after a date' },
]
const MATCH = [
  { value: 'All', label: 'All' },
  { value: 'Any', label: 'Any' },
] as const
const MODES = [
  { value: 'builder', label: 'Builder' },
  { value: 'json', label: 'JSON' },
] as const
/** The word before a row: `Where` for the first row, then `And` or `Or`, from the group. */
/** The root group and root JSON use the full width, with no join word. */
const hasJoin = (node: Node, nested: boolean) => nested || (node.kind !== 'group' && node.kind !== 'raw')
const joinWord = (op: 'All' | 'Any', i: number) => (i === 0 ? 'Where' : op === 'All' ? 'And' : 'Or')

interface AddSignature {
  Args: { path: string; onAdd: (kind: Kind) => void }
}

/** One button with a menu that adds a row of each kind. */
const AddMenu: TOC<AddSignature> = <template>
  <div class="bd-expr-add" data-test-actions={{@path}}>
    <DropdownMenu as |m|>
      <Button @variant="outline" @size="sm" data-test-add {{m.trigger}}>
        <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12" /></svg>
        Add
        <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 8 5 5 5-5" /></svg>
      </Button>
      <m.Content class="bd-expr-menu">
        {{#each KINDS as |k|}}
          <m.Item class="bd-expr-menu-item" data-test-add-kind={{k.kind}} @onSelect={{fn @onAdd k.kind}}>
            <span class="bd-expr-menu-label">{{k.label}}</span>
            <span class="bd-muted">{{k.about}}</span>
          </m.Item>
        {{/each}}
      </m.Content>
    </DropdownMenu>
  </div>
</template>

interface RemoveSignature {
  Args: { label: string; onRemove: () => void }
}

const RemoveButton: TOC<RemoveSignature> = <template>
  <Button class="bd-icon-button" @variant="ghost" @size="icon-sm" aria-label={{@label}} data-test-remove {{on "click" @onRemove}}>
    <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" /></svg>
  </Button>
</template>

// The changes of one node, from its fields.
const setOperator = (node: Condition | TimeCondition, event: Event) => {
  node.operator = OPERATORS.find(op => op === value(event)) ?? 'Equal'
}
const setType = (node: Condition, event: Event) => {
  node.type = TYPES.find(t => t === value(event)) ?? 'string'
  // A boolean select shows only true and false, so the value must be one of them.
  if (node.type === 'boolean' && node.value !== 'false') node.value = 'true'
}
const setProperty = (node: Condition | Percentage, text: string) => (node.property = text)
const setValue = (node: Condition, text: string) => (node.value = text)
const pickValue = (node: Condition, event: Event) => (node.value = value(event))
const pickSegment = (node: SegmentRef, event: Event) => (node.name = value(event))
const setPercentage = (node: Percentage, text: string) => (node.percentage = text)
const setAt = (node: TimeCondition, text: string) => (node.at = text)
const setRaw = (node: Raw, text: string) => (node.text = text)

const OperatorSelect: TOC<{ Args: { node: Condition | TimeCondition } }> = <template>
  <select class="bd-select" aria-label="Operator" data-test-operator {{on "change" (fn setOperator @node)}}>
    {{#each OPERATOR_OPTIONS as |o|}}
      <option value={{o.op}} selected={{eq @node.operator o.op}}>{{o.label}}</option>
    {{/each}}
  </select>
</template>

const ConditionValue: TOC<{ Args: { node: Condition } }> = <template>
  <div class="bd-expr-value">
    <select class="bd-select bd-expr-type" aria-label="Value type" data-test-value-type {{on "change" (fn setType @node)}}>
      {{#each TYPES as |t|}}
        <option value={{t}} selected={{eq @node.type t}}>{{t}}</option>
      {{/each}}
    </select>
    {{#if (eq @node.type "boolean")}}
      <select class="bd-select" aria-label="Value" data-test-value {{on "change" (fn pickValue @node)}}>
        <option value="true" selected={{eq @node.value "true"}}>true</option>
        <option value="false" selected={{eq @node.value "false"}}>false</option>
      </select>
    {{else}}
      <Input
        aria-label="Value"
        placeholder={{if (eq @node.type "number") "0" "value"}}
        inputmode={{if (eq @node.type "number") "decimal"}}
        data-test-value
        @value={{@node.value}}
        @onValueChange={{fn setValue @node}}
      />
    {{/if}}
  </div>
</template>

const ConditionFields: TOC<{ Args: { node: Condition } }> = <template>
  <Input
    class="bd-mono"
    aria-label="Property"
    placeholder="property"
    spellcheck="false"
    data-test-property
    @value={{@node.property}}
    @onValueChange={{fn setProperty @node}}
  />
  <OperatorSelect @node={{@node}} />
  <ConditionValue @node={{@node}} />
</template>

const SegmentFields: TOC<{ Args: { node: SegmentRef; segments: string[] } }> = <template>
  <span class="bd-expr-what" data-kind="segment">Segment</span>
  <span class="bd-expr-fixed">the actor is in</span>
  <select class="bd-select" aria-label="Segment" data-test-segment-name {{on "change" (fn pickSegment @node)}}>
    <option value="" selected={{eq @node.name ""}} disabled>Pick a segment</option>
    {{#each (segmentOptions @segments @node.name) as |name|}}
      <option value={{name}} selected={{eq @node.name name}}>{{name}}</option>
    {{/each}}
  </select>
</template>

const PercentageFields: TOC<{ Args: { node: Percentage } }> = <template>
  <span class="bd-expr-what" data-kind="percentage">Share of actors</span>
  <span class="bd-expr-fixed">is in the first</span>
  <div class="bd-expr-value">
    <Input
      class="bd-expr-percent"
      aria-label="Percentage of actors"
      inputmode="decimal"
      placeholder="25"
      data-test-percentage-value
      @value={{@node.percentage}}
      @onValueChange={{fn setPercentage @node}}
    />
    <span class="bd-expr-unit">% by</span>
    <Input
      class="bd-mono"
      aria-label="Property to bucket by"
      spellcheck="false"
      data-test-percentage-property
      @value={{@node.property}}
      @onValueChange={{fn setProperty @node}}
    />
  </div>
</template>

const TimeFields: TOC<{ Args: { node: TimeCondition } }> = <template>
  <span class="bd-expr-what" data-kind="time">Current time</span>
  <OperatorSelect @node={{@node}} />
  <Input
    class="bd-mono"
    aria-label="Time (RFC 3339)"
    placeholder="2027-01-01T00:00:00Z"
    spellcheck="false"
    data-test-time
    @value={{@node.at}}
    @onValueChange={{fn setAt @node}}
  />
</template>

const RawFields: TOC<{ Args: { node: Raw; errorId: string } }> = <template>
  <div class="bd-expr-json">
    <Textarea
      class="bd-mono"
      aria-label="Expression as JSON"
      aria-invalid={{if (firstProblem @node) "true"}}
      aria-describedby={{@errorId}}
      spellcheck="false"
      data-test-raw
      @value={{@node.text}}
      @onValueChange={{fn setRaw @node}}
    />
    {{#if (firstProblem @node)}}
      <p class="bd-expr-error" id={{@errorId}} data-test-raw-error>{{firstProblem @node}}</p>
    {{else}}
      <p class="bd-muted" id={{@errorId}}>JSON: the builder cannot show this part.</p>
    {{/if}}
  </div>
</template>

/** The fields of a node that is not a group. A group shows none of them. */
const LeafFields: TOC<{ Args: { node: Node; segments: string[]; errorId: string } }> = <template>
  {{#let (asCondition @node) as |c|}}
    {{#if c}}
      <ConditionFields @node={{c}} />
    {{/if}}
  {{/let}}

  {{#let (asSegment @node) as |s|}}
    {{#if s}}
      <SegmentFields @node={{s}} @segments={{@segments}} />
    {{/if}}
  {{/let}}

  {{#let (asPercentage @node) as |p|}}
    {{#if p}}
      <PercentageFields @node={{p}} />
    {{/if}}
  {{/let}}

  {{#let (asTime @node) as |t|}}
    {{#if t}}
      <TimeFields @node={{t}} />
    {{/if}}
  {{/let}}

  {{#let (asRaw @node) as |r|}}
    {{#if r}}
      <RawFields @node={{r}} @errorId={{@errorId}} />
    {{/if}}
  {{/let}}
</template>

const GroupHead: TOC<{
  Args: {
    group: Group
    setOp: (group: Group, op: string) => void
    nested: boolean
    readonly: boolean
    onRemove: () => void
  }
}> = <template>
  <div class="bd-expr-group-head">
    <span class="bd-expr-match">Match</span>
    <Segmented
      aria-label="Match all or any"
      data-op={{@group.op}}
      data-test-match
      @value={{@group.op}}
      @options={{MATCH}}
      @onChange={{fn @setOp @group}}
    />
    <span class="bd-muted">of these conditions</span>
    {{#unless @readonly}}
      <span class="bd-expr-head-end">
        {{#if @nested}}
          <RemoveButton @label="Remove the group" @onRemove={{@onRemove}} />
        {{else}}
          <Button @variant="ghost" @size="sm" data-test-remove {{on "click" @onRemove}}>Remove all</Button>
        {{/if}}
      </span>
    {{/unless}}
  </div>
</template>

interface NodeSignature {
  Args: {
    node: Node
    path: string
    /** The word before the row: `Where`, `And` or `Or`. */
    join: string
    /** Is the node a child of a group? The root group has no box. */
    nested: boolean
    segments: string[]
    readonly: boolean
    onRemove: () => void
  }
}

/**
 * One node of the tree, as a row with the same columns for each kind: the join word, what the
 * row tests, the operator, the value, and the remove button. A group is a box in its row, and it
 * renders its children with this component.
 */
class ExpressionNode extends Component<NodeSignature> {
  errorId = `${guidFor(this)}-raw-error`

  add = (group: Group, kind: Kind) => {
    group.children = [...group.children, make(kind, group.op)]
  }
  removeChild = (group: Group, child: Node) => {
    group.children = group.children.filter(c => c !== child)
  }
  setOp = (group: Group, op: string) => {
    group.op = op === 'Any' ? 'Any' : 'All'
  }
  <template>
    <div class="bd-expr-row bd-expr-{{@node.kind}}" data-nested={{if (hasJoin @node @nested) "true"}} data-test-node={{@path}}>
      {{#if (hasJoin @node @nested)}}<span class="bd-expr-join">{{@join}}</span>{{/if}}

      {{#let (asGroup @node) as |group|}}
        {{#if group}}
          <div class="bd-expr-box">
            <GroupHead
              @group={{group}}
              @setOp={{this.setOp}}
              @nested={{@nested}}
              @readonly={{@readonly}}
              @onRemove={{@onRemove}}
            />
            {{#each group.children as |child i|}}
              <ExpressionNode
                @node={{child}}
                @path={{childPath @path i}}
                @join={{joinWord group.op i}}
                @nested={{true}}
                @segments={{@segments}}
                @readonly={{@readonly}}
                @onRemove={{fn this.removeChild group child}}
              />
            {{else}}
              <p class="bd-expr-empty">This group has no conditions. Add one, or remove the group.</p>
            {{/each}}
            {{#unless @readonly}}
              <AddMenu @path={{@path}} @onAdd={{fn this.add group}} />
            {{/unless}}
          </div>
        {{/if}}
      {{/let}}

      <LeafFields @node={{@node}} @segments={{@segments}} @errorId={{this.errorId}} />

      {{#unless (asGroup @node)}}
        {{#unless @readonly}}
          <RemoveButton @label={{if (asRaw @node) "Remove the expression" "Remove the condition"}} @onRemove={{@onRemove}} />
        {{/unless}}
      {{/unless}}
    </div>
  </template>
}

interface Signature {
  Args: {
    root: Node | null
    onChange: (root: Node | null) => void
    segments: string[]
    readonly: boolean
    /** The text when there is no expression. */
    empty: string
  }
  Blocks: {
    /** The start of the header: a title, or the fields of a rule. The mode toggle is at its end. */
    title: []
  }
}

const Words: TOC<{ Args: { editor: ExpressionEditor } }> = <template>
  {{#unless @editor.isRaw}}
    <p class="bd-expr-words" data-test-words><span class="bd-muted">In words:</span> {{@editor.words}}</p>
  {{/unless}}
  {{#if @editor.message}}
    <p class="bd-expr-error bd-expr-message" role="status" data-test-json-message>{{@editor.message}}</p>
  {{/if}}
</template>

const RootActions: TOC<{ Args: { editor: ExpressionEditor; readonly: boolean } }> = <template>
  {{#unless @editor.isGroup}}
    {{#unless @editor.isRaw}}
      {{#unless @readonly}}
        <AddMenu @path="top" @onAdd={{@editor.wrap}} />
      {{/unless}}
    {{/unless}}
  {{/unless}}
</template>

/** A builder for one expression, with its plain words and a switch to its JSON. */
export default class ExpressionEditor extends Component<Signature> {
  @tracked message = ''

  get isRaw() {
    return this.args.root instanceof Raw
  }

  get isGroup() {
    return this.args.root instanceof Group
  }

  get mode() {
    return this.isRaw ? 'json' : 'builder'
  }

  get words() {
    return this.args.root ? inWords(this.args.root) : ''
  }

  start = () => this.args.onChange(make('group', 'Any'))
  clear = () => this.args.onChange(null)

  /** A root that is not a group becomes the first child of an `All` group. */
  wrap = (kind: Kind) => {
    if (this.args.root) this.args.onChange(new Group('All', [this.args.root, make(kind, 'All')]))
  }

  setMode = (mode: string) => {
    if (mode !== this.mode) this.toggle()
  }

  toggle = () => {
    const root = this.args.root
    if (!root) return
    if (root instanceof Raw) {
      const read = readJson(root.text)
      if ('error' in read) {
        this.message = `Fix the JSON first: ${read.error}`
        return
      }
      const node = fromExpression(read.expression)
      if (node instanceof Raw) {
        this.message = 'The builder cannot show this expression. Edit it as JSON.'
        return
      }
      this.message = ''
      this.args.onChange(node)
      return
    }
    const found = problems(root)
    if (found.length) {
      this.message = `Fix the problems first: ${found.join(' ')}`
      return
    }
    this.message = ''
    this.args.onChange(new Raw(JSON.stringify(toExpression(root), null, 2)))
  }

  <template>
    <div class="bd-expr" data-test-expression>
      <div class="bd-expr-head">
        <div class="bd-expr-title">{{yield to="title"}}</div>
        {{#if @root}}
          <Segmented
            aria-label="Editor"
            data-test-mode
            @value={{this.mode}}
            @options={{MODES}}
            @onChange={{this.setMode}}
          />
        {{/if}}
      </div>
      {{#if @root}}
        <Words @editor={{this}} />
        <div class="bd-expr-scroll">
          <div class="bd-expr-rows">
            <ExpressionNode
              @node={{@root}}
              @path="root"
              @join="Where"
              @nested={{false}}
              @segments={{@segments}}
              @readonly={{@readonly}}
              @onRemove={{this.clear}}
            />
            <RootActions @editor={{this}} @readonly={{@readonly}} />
          </div>
        </div>
      {{else}}
        <div class="bd-expr-none">
          <p class="bd-empty">{{@empty}}</p>
          {{#unless @readonly}}
            <Button @variant="outline" @size="sm" data-test-start {{on "click" this.start}}>Add conditions</Button>
          {{/unless}}
        </div>
      {{/if}}
    </div>
  </template>
}
