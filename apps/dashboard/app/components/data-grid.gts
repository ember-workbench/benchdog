import Component from '@glimmer/component'
import { cached } from '@glimmer/tracking'
import { htmlSafe } from '@ember/template'
import { hash } from '@ember/helper'
import { on } from '@ember/modifier'
import { modifier } from 'ember-modifier'
import {
  createExpandedRowModel,
  rowExpandingFeature,
  sortFn_basic,
} from '@ember-lattice/core'
import { LatticeGrid } from '@ember-lattice/ember'

import { phoneWidth } from '../phone.ts'
import TwoLineList from './two-line-list.gts'
import type { DashboardColumn } from './two-line-list.gts'

export type { DataCellSignature } from './two-line-list.gts'

interface Signature<T extends object> {
  Element: HTMLElement
  Args: {
    /** The accessible name of the grid. */
    label: string
    rows: readonly T[]
    /** The ID of a row. Default: its index. */
    rowId?: (row: T, index: number) => string
    /**
     * The most rows in view. A longer list scrolls in the grid, and the grid puts only the rows
     * in view in the DOM (the virtual rows of Lattice). Default: 12.
     */
    maxRows?: number
    /** Called with the id of a row on a click or on Enter in it. */
    onRowActivate?: (id: string) => void
    /**
     * The tone of a row: `current` (the row at the playhead of a replay), `past`, `future`
     * (after the playhead, grey) or `selected`. The row element gets it as `data-tone`.
     */
    rowTone?: (row: T) => string | undefined
    /** The index of a row to keep in view. A new value scrolls the grid to it. */
    followIndex?: number | null
    /** Called when the user scrolls the grid. A scroll of `followIndex` does not call it. */
    onUserScroll?: () => void
    /**
     * The rows under a row (a tree). A row with rows under it gets a toggle in its first cell, and
     * opens to show them. Sorting sorts the top rows.
     */
    subRows?: (row: T) => readonly T[] | undefined
    /**
     * Fill the height of a flex column (an inspector panel, FR-17) in place of the height of
     * `maxRows`. The rows in view are the rows that fit.
     */
    fill?: boolean
  }
  /**
   * The template form of Lattice 1.1 (Lattice ADR 0028): the block declares the columns with
   * `<g.Column>`, and a `<:cell>` block gives the content of a cell. A column sorts only with
   * `@sortable={{true}}`. Each column resizes: drag the edge of its header, or use the arrow keys.
   *
   * On a phone each row has two lines. `@at` gives the place of a column in them, and
   * `@phoneCell` a shorter cell (see `RowPlace` in `two-line-list.gts`).
   */
  Blocks: { default: [{ Column: DashboardColumn<T> }] }
}

/** The row height of the Lattice theme (`--lt-row-height`) at the default density. */
const ROW_PX = 32

/** The sort functions of the grid: `basic` sorts numbers as numbers and text as text. */
const features = { sortFns: { basic: sortFn_basic } }

/** The features of a grid with rows under rows (`@subRows`). */
const treeFeatures = { ...features, rowExpandingFeature, expandedRowModel: createExpandedRowModel() }

/**
 * The options of each column with no arg for them: the share of the free width, the smallest
 * width (on a phone the grid scrolls across) and the sort function. A first click sorts a number
 * column from the lowest, as a text column.
 */
const COLUMN_DEFAULTS = { flex: 1, minSize: 96, sortFn: 'basic' }

/**
 * A data grid of the dashboard: a Lattice grid in the template form, with the Joinery tokens.
 * The grid is as high as its rows, up to `@maxRows`; it shows more rows with a scroll, and puts
 * only the rows in view in the DOM.
 */
export default class DataGrid<T extends object> extends Component<Signature<T>> {
  get features() {
    return this.args.subRows ? treeFeatures : features
  }

  @cached
  get tableOptions() {
    const subRows = this.args.subRows
    return {
      defaultColumn: COLUMN_DEFAULTS,
      sortDescFirst: false,
      getRowId: (row: T, index: number) => this.args.rowId?.(row, index) ?? String(index),
      ...(subRows ? { getSubRows: (row: T) => subRows(row) } : {}),
    }
  }

  /**
   * Two lines for each row on a phone. A panel that fills its height or follows the playhead stays
   * a grid. The rows under a row do not show in the two lines: the inspector has them.
   */
  get twoLines() {
    const { fill, followIndex } = this.args
    return phoneWidth.matches && !fill && followIndex === undefined
  }

  idOf = (row: T, index: number) => this.args.rowId?.(row, index) ?? String(index)

  /** A new array when the rows change, for example after a search or a refresh of the route. */
  @cached
  get rows() {
    return [...this.args.rows]
  }

  /** The tone of each row by its ID, with the rows under rows. */
  @cached
  get tones(): Map<string, string> | null {
    const tone = this.args.rowTone
    if (!tone) return null
    const map = new Map<string, string>()
    // The same IDs as `getRowId` of the table.
    const visit = (rows: readonly T[]) =>
      rows.forEach((row, index) => {
        const value = tone(row)
        if (value) map.set(this.args.rowId?.(row, index) ?? String(index), value)
        const under = this.args.subRows?.(row)
        if (under) visit(under)
      })
    visit(this.args.rows)
    return map
  }

  /**
   * Puts `data-tone` on each rendered row. The grid recycles its row elements when it scrolls,
   * so a new `data-row-id` sets the tone again.
   */
  tone = modifier((element: HTMLElement, [tones]: [Map<string, string> | null]) => {
    if (!tones) return
    const apply = () => {
      for (const row of element.querySelectorAll<HTMLElement>('[role=row][data-row-id]')) {
        const value = tones.get(row.dataset.rowId ?? '')
        if (value) row.dataset.tone = value
        else delete row.dataset.tone
      }
    }
    apply()
    const observer = new MutationObserver(apply)
    observer.observe(element, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-row-id'] })
    return () => observer.disconnect()
  })

/** The height for the header row and the rows in view. */
  get style() {
    if (this.args.fill) return htmlSafe('')
    const rows = Math.max(1, Math.min(this.args.rows.length, this.args.maxRows ?? 12))
    return htmlSafe(`block-size: ${(rows + 1) * ROW_PX + 2}px`)
  }

  /** A click on a row activates it. */
  click = (event: MouseEvent) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[role=row][data-row-id]')
    if (row?.closest('[role=rowgroup]') && row.dataset.rowId) this.args.onRowActivate?.(row.dataset.rowId)
  }

  activate = ({ row }: { row: { id: string } }) => this.args.onRowActivate?.(row.id)

  /**
   * Scrolls to `followIndex`, and tells the owner when the user scrolls. A scroll is the user's
   * only just after a wheel, a touch, a pointer or a key in the grid: a scroll of the code (this
   * one, Lattice, a resize of a grid that fills a panel) does not turn the follow off. A new height
   * keeps the followed row in the middle (FR-17).
   */
  follow = modifier((element: HTMLElement, [index]: [number | null | undefined]) => {
    const scroller = element.querySelector<HTMLElement>('.lt-scroller')
    if (!scroller) return
    // The position of the last scroll that the grid made itself.
    let mine = -1
    const place = () => {
      if (index === null || index === undefined || index < 0) return
      const top = Math.max(0, (index + 1) * ROW_PX - scroller.clientHeight / 2)
      if (Math.abs(scroller.scrollTop - top) > 1) {
        scroller.scrollTop = top
        mine = scroller.scrollTop
      }
    }
    place()
    let height = scroller.clientHeight
    const resized = new ResizeObserver(() => {
      if (scroller.clientHeight === height) return
      height = scroller.clientHeight
      place()
    })
    resized.observe(scroller)
    let input = -Infinity
    const mark = () => (input = performance.now())
    const INPUT = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const
    for (const type of INPUT) scroller.addEventListener(type, mark, { passive: true })
    let lastTop = scroller.scrollTop
    const onScroll = () => {
      // A scroll across (a narrow panel) does not move the rows.
      if (scroller.scrollTop === lastTop) return
      lastTop = scroller.scrollTop
      if (mine >= 0 && Math.abs(scroller.scrollTop - mine) <= 2) return
      if (performance.now() - input > 1000) return
      this.args.onUserScroll?.()
    }
    scroller.addEventListener('scroll', onScroll)
    return () => {
      resized.disconnect()
      for (const type of INPUT) scroller.removeEventListener(type, mark)
      scroller.removeEventListener('scroll', onScroll)
    }
  })

  <template>
    {{#if this.twoLines}}
      <TwoLineList
        @label={{@label}}
        @rows={{this.rows}}
        @rowId={{this.idOf}}
        @tones={{this.tones}}
        @onRowActivate={{@onRowActivate}}
        ...attributes
        as |g|
      >
        {{yield g}}
      </TwoLineList>
    {{else}}
    {{! eslint-disable-next-line ember/template-no-invalid-interactive -- the keyboard uses the cells of the grid; this click is for the rest of a row }}
    <div class="bd-grid" data-fill={{if @fill "true"}} style={{this.style}} {{on "click" this.click}} {{this.follow @followIndex}} {{this.tone this.tones}} ...attributes>
      <LatticeGrid
        @data={{this.rows}}
        @features={{this.features}}
        @tableOptions={{this.tableOptions}}
        @label={{@label}}
        @onCellActivate={{this.activate}}
        as |g|
      >
        {{! Lattice 1.1 makes resize opt-in for each column; every dashboard column resizes. }}
        {{yield (hash Column=(component g.Column resizable=true))}}
      </LatticeGrid>
    </div>
    {{/if}}
  </template>
}
