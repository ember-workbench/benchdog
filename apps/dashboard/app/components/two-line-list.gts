import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { fn, hash } from '@ember/helper'
import { on } from '@ember/modifier'
import type { GridColumns } from '@ember-lattice/ember'
import type { ComponentLike } from '@glint/template'

/** What a cell component of the dashboard gets: the data row of its cell. */
export interface DataCellSignature<T> {
  Args: { row: T }
}

/**
 * The place of a column in the two-line row of a phone:
 *
 * - `title` and `end`: the first line, at the left and at the right.
 * - `meta` and `sub`: the second line, at the left and at the right.
 * - `fact`: the second line, with the label of the column before the value.
 *
 * A column with no place does not show on a phone: the inspector has its value.
 */
export type RowPlace = 'title' | 'end' | 'meta' | 'sub' | 'fact'

interface PhoneArgs<T> {
  at?: RowPlace
  /** The content of the cell on a phone, in place of the `<:cell>` block. */
  phoneCell?: ComponentLike<DataCellSignature<T>>
}

type SignatureOf<C> = C extends ComponentLike<infer S> ? S : never
type LatticeColumn<T> = SignatureOf<GridColumns<T>['Column']>
type ArgsOf<S> = S extends { Args: infer A } ? A : never
type BlocksOf<S> = S extends { Blocks: infer B } ? B : never

/** `<g.Column>` of a dashboard grid: a Lattice column with its place on a phone. */
export type DashboardColumn<T> = ComponentLike<{
  Args: ArgsOf<LatticeColumn<T>> & PhoneArgs<T>
  Blocks: BlocksOf<LatticeColumn<T>>
}>

/** The args of `<g.Column>` that a phone cell reads. */
interface CellArgs {
  id: string
  label?: string
  value?: (row: never, index: number) => unknown
  format?: (value: unknown) => string
  at?: RowPlace
  phoneCell?: ComponentLike<DataCellSignature<unknown>>
  /** Bound by the row: the data, its index, and the line that renders now. */
  row: unknown
  index: number
  line: 1 | 2
}

const LINE: Record<RowPlace, 1 | 2> = { title: 1, end: 1, meta: 2, sub: 2, fact: 2 }

/** One cell of a two-line row. It takes the args and the block of `<g.Column>`. */
class PhoneCell extends Component<{
  Args: CellArgs
  Blocks: { cell: [{ data: unknown; text: string; value: unknown }] }
}> {
  get shows() {
    return this.args.at !== undefined && LINE[this.args.at] === this.args.line
  }

  get value() {
    return this.args.value?.(this.args.row as never, this.args.index)
  }

  get text() {
    const { value } = this
    return this.args.format ? this.args.format(value) : String(value ?? '')
  }

  <template>
    {{~#if this.shows~}}
      <span class="bd-two-line-cell" data-at={{@at}} data-test-cell={{@id}}>
        {{~#if (eq @at "fact")}}<span class="bd-two-line-label">{{@label}}</span> {{/if~}}
        {{~#if @phoneCell~}}
          <@phoneCell @row={{@row}} />
        {{~else if (has-block "cell")~}}
          {{yield (hash data=@row text=this.text value=this.value) to="cell"}}
        {{~else~}}
          {{this.text}}
        {{~/if~}}
      </span>
    {{~/if~}}
  </template>
}

const eq = (a: unknown, b: unknown) => a === b
const LINES = [1, 2] as const

interface Signature<T extends object> {
  Element: HTMLUListElement
  Args: {
    label: string
    rows: readonly T[]
    rowId: (row: T, index: number) => string
    /** The tone of each row by its id, as the `@rowTone` of a grid. */
    tones: Map<string, string> | null
    onRowActivate?: (id: string) => void
  }
  Blocks: { default: [{ Column: DashboardColumn<T> }] }
}

/**
 * The rows of a grid on a phone: two lines for each row, with no columns. `DataGrid` shows it in
 * place of the Lattice grid when the window is narrow. It renders the same `<g.Column>` block.
 */
export default class TwoLineList<T extends object> extends Component<Signature<T>> {
  idOf = (row: T, index: number) => this.args.rowId(row, index)
  toneOf = (row: T, index: number) => this.args.tones?.get(this.args.rowId(row, index))
  activate = (row: T, index: number) => this.args.onRowActivate?.(this.args.rowId(row, index))
  /** The declaration of a cell has the type of a Lattice column: it takes the same args. */
  column = PhoneCell as unknown as typeof PhoneCell & DashboardColumn<T>

  <template>
    <ul class="bd-two-line-list" aria-label={{@label}} data-test-two-line-list ...attributes>
      {{#each @rows as |row index|}}
        {{! The link in the row is the control for the keyboard. A click on the row does the same. }}
        {{! eslint-disable-next-line ember/template-no-invalid-interactive -- the link in the row is the control for the keyboard }}
        <li class="bd-two-line-row" data-row-id={{this.idOf row index}} data-tone={{this.toneOf row index}} data-active={{if @onRowActivate "true"}} {{on "click" (fn this.activate row index)}}>
          {{#each LINES as |line|}}
            <span class="bd-two-line-line" data-line={{line}}>
              {{~yield (hash Column=(component this.column row=row index=index line=line))~}}
            </span>
          {{/each}}
        </li>
      {{/each}}
    </ul>
  </template>
}

/** The text cell of a phone row with a service dot. */
export const Dotted: TOC<{ Element: HTMLElement; Blocks: { default: [] } }> = <template>
  <span class="bd-svc-cell"><i class="bd-svc-dot" aria-hidden="true" ...attributes></i>{{yield}}</span>
</template>
