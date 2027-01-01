import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { cached, tracked } from '@glimmer/tracking'
import { fn } from '@ember/helper'
import { on } from '@ember/modifier'
import { htmlSafe } from '@ember/template'
import { modifier } from 'ember-modifier'

import { durationText, serviceColor } from '../trace-model.ts'
import type { TraceModel, TraceNode } from '../trace-model.ts'

/** The height of a row, in px. */
const ROW_PX = 26
/** The smallest width of a bar that shows its name. */
const LABEL_PX = 48

interface Bar {
  node: TraceNode
  left: number
  width: number
  /** Computed with the layout, so the template calls fewer helpers for each of 2,000 bars. */
  style: ReturnType<typeof htmlSafe>
  start: number
  end: number
  label: boolean
}

interface Merged {
  depth: number
  count: number
  left: number
  width: number
  fromMs: number
  toMs: number
}

interface Signature {
  Element: HTMLDivElement
  Args: {
    trace: TraceModel
    selected: string
    onSelect: (spanId: string) => void
    /** The zoom window in ms. `from` and `to` 0: the whole trace. */
    from: number
    to: number
    onZoom: (from: number, to: number) => void
    /** The spans that stay at full colour, or `null` when no span is dimmed. */
    dimmed: Set<string> | null
    /** Show the outline of the critical path. */
    critical: boolean
  }
}

const eq = (a: unknown, b: unknown) => a === b

/** The bar of a span in the zoom window. `scale` is the pixels of 1 ms. */
function barOf(node: TraceNode, [a, b]: [number, number], scale: number): Bar {
  const left = (Math.max(node.startMs, a) - a) * scale
  const right = (Math.min(node.endMs, b) - a) * scale
  const width = right - left
  return {
    node,
    left,
    width,
    style: htmlSafe(
      `left:${left}px;width:${Math.max(width, 1)}px;top:${node.depth * ROW_PX}px;--c:${serviceColor(node.service)}`,
    ),
    start: Math.round(node.startMs),
    end: Math.round(node.endMs),
    label: width >= LABEL_PX,
  }
}

/** The bars of one row in groups: the space between two bars of a group is 1 pixel or less. */
function neighbours(bars: Bar[]): Bar[][] {
  bars.sort((x, y) => x.left - y.left)
  const groups: Bar[][] = []
  let last: Bar | undefined
  for (const bar of bars) {
    if (last && bar.left - (last.left + last.width) <= 1) groups.at(-1)!.push(bar)
    else groups.push([bar])
    last = bar
  }
  return groups
}

function mergedOf(depth: number, group: Bar[]): Merged {
  const first = group[0]!
  const last = group.at(-1)!
  return {
    depth,
    count: group.length,
    left: first.left,
    width: Math.max(1, last.left + last.width - first.left),
    fromMs: Math.min(...group.map(g => g.node.startMs)),
    toMs: Math.max(...group.map(g => g.node.endMs)),
  }
}

/** The name of a bar for a screen reader: `SELECT products, shop-api, 9 ms`, and `error`. */
export const barName = (n: TraceNode) =>
  [n.name, n.service, durationText(n.durationMs), n.error ? 'error' : ''].filter(Boolean).join(', ')

const BarText: TOC<{ Args: { bar: Bar } }> = <template>{{#if @bar.label}}<span data-hop={{if @bar.node.hopFrom "true"}}>{{@bar.node.name}}</span><span class="bd-sr-only">, {{@bar.node.service}}, </span><small>{{durationText @bar.node.durationMs}}</small>{{else}}<span class="bd-sr-only">{{@bar.node.name}}, {{@bar.node.service}}, {{durationText @bar.node.durationMs}}</span>{{/if}}{{#if @bar.node.error}}<span class="bd-sr-only">, error</span>{{/if}}</template>

/**
 * The flame graph of a trace (FR-2, DEC-8): one row for each depth, and each span a button at its
 * time, in its service colour. A minimap shows the zoom window. A double click zooms to a span;
 * Ctrl and the wheel, a drag on the axis, `+` and `-` zoom; Escape resets. The arrow keys move to
 * the parent, the first child and the siblings; Enter selects. Bars narrower than 1 pixel next to
 * each other merge into one grey bar, which zooms in on a click.
 */
export default class FlameGraph extends Component<Signature> {
  @tracked width = 1000
  @tracked focusId = ''
  /** The drag on the axis: its start and end in px, or `null`. */
  @tracked drag: { a: number; b: number } | null = null

  get window(): [number, number] {
    const { from, to } = this.args
    return to > from ? [from, to] : [0, this.args.trace.totalMs || 1]
  }

  get scale() {
    const [a, b] = this.window
    return this.width / Math.max(b - a, 0.001)
  }

  get rangeText() {
    const [a, b] = this.window
    return `${durationText(a)} – ${durationText(b)}`
  }

  get ticks() {
    const [a, b] = this.window
    return [0, 0.25, 0.5, 0.75, 1].map(f => ({
      text: durationText(a + (b - a) * f),
      style: htmlSafe(`left:${f * 100}%`),
    }))
  }

  /** The bars in tree order, and the merged bars of the spans under 1 pixel. */
  @cached
  get layout(): { bars: Bar[]; merged: Merged[] } {
    const [a, b] = this.window
    const scale = this.scale
    const visible: Bar[] = []
    for (const node of this.args.trace.nodes) {
      if (node.endMs < a || node.startMs > b) continue
      visible.push(barOf(node, [a, b], scale))
    }
    // The spans under 1 pixel, by row and start: next to each other, they merge.
    const byRow = new Map<number, Bar[]>()
    for (const bar of visible) {
      if (bar.width >= 1) continue
      byRow.set(bar.node.depth, [...(byRow.get(bar.node.depth) ?? []), bar])
    }
    const hidden = new Set<string>()
    const merged: Merged[] = []
    for (const [depth, bars] of byRow) {
      for (const group of neighbours(bars)) {
        if (group.length < 2) continue
        for (const g of group) hidden.add(g.node.id)
        merged.push(mergedOf(depth, group))
      }
    }
    return { bars: visible.filter(bar => !hidden.has(bar.node.id)), merged }
  }

  get rowsStyle() {
    return htmlSafe(`height:${this.args.trace.depthCount * ROW_PX}px`)
  }

  /**
   * The bar that has the tab stop: the focused one, else the selected one, else the root. A bar
   * that the zoom hides cannot have it, so then the first bar has it.
   */
  @cached
  get tabStop() {
    const { bars } = this.layout
    const ids = new Set(bars.map(bar => bar.node.id))
    const wanted = [this.focusId, this.args.selected, this.args.trace.root?.id ?? '']
    return wanted.find(id => ids.has(id)) ?? bars[0]?.node.id ?? ''
  }

  mergedStyle = (m: Merged) =>
    htmlSafe(`left:${m.left}px;width:${Math.max(m.width, 2)}px;top:${m.depth * ROW_PX}px`)

  isDim = (node: TraceNode) => (this.args.dimmed ? !this.args.dimmed.has(node.id) : false)

  isCritical = (node: TraceNode) => this.args.critical && this.args.trace.critical.has(node.id)

  select = (node: TraceNode) => {
    this.focusId = node.id
    this.args.onSelect(node.id)
  }

  zoomTo = (node: TraceNode) => this.args.onZoom(Math.floor(node.startMs), Math.ceil(node.endMs))

  zoomMerged = (m: Merged) => {
    const pad = Math.max((m.toMs - m.fromMs) * 0.1, 0.01)
    this.args.onZoom(Math.max(0, m.fromMs - pad), m.toMs + pad)
  }

  /** Zooms by `factor` around the middle of the window (`+` is 0.5, `-` is 2). */
  zoomBy(factor: number, at = 0.5) {
    const [a, b] = this.window
    const total = this.args.trace.totalMs
    const span = Math.min(total, Math.max((b - a) * factor, 0.01))
    const center = a + (b - a) * at
    let from = Math.max(0, center - span * at)
    const to = Math.min(total, from + span)
    from = Math.max(0, to - span)
    if (from <= 0 && to >= total) this.args.onZoom(0, 0)
    else this.args.onZoom(Number(from.toFixed(2)), Number(to.toFixed(2)))
  }

  #move(element: HTMLElement, id: string | undefined) {
    if (!id) return
    this.focusId = id
    element.querySelector<HTMLElement>(`[data-id="${id}"]`)?.focus()
  }

  key = (event: KeyboardEvent) => {
    const element = event.currentTarget as HTMLElement
    const id = (event.target as HTMLElement).dataset.id ?? this.tabStop
    const node = this.args.trace.node(id)
    if (this.#arrowKey(event.key, element, node) || this.#commandKey(event.key, node))
      event.preventDefault()
  }

  /** The arrow keys move to the parent, the first child and the siblings. `true` for an arrow key. */
  #arrowKey(key: string, element: HTMLElement, node: TraceNode | undefined): boolean {
    const sibling = (step: number) => {
      const siblings = node ? (node.parent?.children ?? this.args.trace.roots) : []
      return siblings[(node ? siblings.indexOf(node) : -1) + step]
    }
    switch (key) {
      case 'ArrowUp':
        this.#move(element, node?.parent?.id)
        return true
      case 'ArrowDown':
        this.#move(element, node?.children[0]?.id)
        return true
      case 'ArrowLeft':
        this.#move(element, sibling(-1)?.id)
        return true
      case 'ArrowRight':
        this.#move(element, sibling(1)?.id)
        return true
      default:
        return false
    }
  }

  /** Enter selects, `+` and `-` zoom, and Escape resets. `true` for one of these keys. */
  #commandKey(key: string, node: TraceNode | undefined): boolean {
    if (key === 'Enter' && node) this.select(node)
    else if (key === '+' || key === '=') this.zoomBy(0.5)
    else if (key === '-') this.zoomBy(2)
    else if (key === 'Escape') this.args.onZoom(0, 0)
    else return false
    return true
  }

  /** Ctrl and the wheel zoom around the pointer. */
  wheel = (event: WheelEvent) => {
    if (!event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const at = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width))
    this.zoomBy(event.deltaY < 0 ? 0.8 : 1.25, at)
  }

  dragStart = (event: PointerEvent) => {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const x = event.clientX - box.left
    this.drag = { a: x, b: x }
    ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
  }

  dragMove = (event: PointerEvent) => {
    if (!this.drag) return
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
    this.drag = { ...this.drag, b: Math.min(box.width, Math.max(0, event.clientX - box.left)) }
  }

  dragEnd = () => {
    const drag = this.drag
    this.drag = null
    if (!drag || Math.abs(drag.b - drag.a) < 4) return
    const [a] = this.window
    const from = a + Math.min(drag.a, drag.b) / this.scale
    const to = a + Math.max(drag.a, drag.b) / this.scale
    this.args.onZoom(Math.floor(from), Math.ceil(to))
  }

  get dragStyle() {
    const d = this.drag
    return d ? htmlSafe(`left:${Math.min(d.a, d.b)}px;width:${Math.abs(d.b - d.a)}px`) : null
  }

  /** Keeps `width` at the width of the rows. */
  measure = modifier((element: HTMLElement) => {
    const update = () => {
      const width = element.clientWidth
      if (width > 0 && width !== this.width) this.width = width
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  })

  /** The minimap: each span as a thin line on a canvas, and the zoom window as a frame. */
  minimap = modifier(
    (canvas: HTMLCanvasElement, [trace, from, to]: [TraceModel, number, number]) => {
      const draw = () => {
        const width = canvas.clientWidth || 600
        const height = canvas.clientHeight || 28
        const ratio = window.devicePixelRatio || 1
        canvas.width = width * ratio
        canvas.height = height * ratio
        const g = canvas.getContext('2d')
        if (!g) return
        g.scale(ratio, ratio)
        const total = trace.totalMs || 1
        const rowH = Math.max(1, (height - 4) / Math.max(trace.depthCount, 1))
        const style = getComputedStyle(canvas)
        const colors = new Map<string, string>()
        const colorOf = (service: string) => {
          const token = serviceColor(service).slice(4, -1)
          if (!colors.has(token)) colors.set(token, style.getPropertyValue(token).trim() || '#888')
          return colors.get(token)!
        }
        for (const n of trace.nodes) {
          g.fillStyle = colorOf(n.service)
          g.fillRect((n.startMs / total) * width, 2 + n.depth * rowH, Math.max(1, (n.durationMs / total) * width), Math.max(1, rowH - 1))
        }
        if (to > from) {
          g.strokeStyle = style.getPropertyValue('--foreground').trim() || '#000'
          g.lineWidth = 1.5
          g.strokeRect((from / total) * width, 1, ((to - from) / total) * width, height - 2)
        }
      }
      // The minimap draws after the render, so it does not slow the first view of the bars.
      let frame = requestAnimationFrame(draw)
      const observer = new ResizeObserver(() => {
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(draw)
      })
      observer.observe(canvas)
      return () => {
        cancelAnimationFrame(frame)
        observer.disconnect()
      }
    },
  )

  <template>
    <div class="bd-flame" role="group" aria-label="Flame graph" ...attributes>
      <canvas class="bd-flame-mini" aria-hidden="true" {{this.minimap @trace @from @to}}></canvas>
      {{! eslint-disable-next-line ember/template-no-pointer-down-event-binding -- a drag starts at pointerdown; the keyboard zooms with + and - }}
      <div class="bd-flame-axis" title="Drag to zoom" {{on "pointerdown" this.dragStart}} {{on "pointermove" this.dragMove}} {{on "pointerup" this.dragEnd}}>
        {{#each this.ticks as |t|}}<span style={{t.style}}>{{t.text}}</span>{{/each}}
        {{#if this.dragStyle}}<i class="bd-flame-drag" style={{this.dragStyle}}></i>{{/if}}
      </div>
      <p class="bd-sr-only" data-test-flame-range aria-live="polite">{{this.rangeText}}</p>
      {{! eslint-disable-next-line ember/template-no-invalid-interactive -- the focus is on a bar; its keys and the wheel come up to this element }}
      <div
        class="bd-flame-rows"
        style={{this.rowsStyle}}
        data-test-flame-rows
        data-rows={{@trace.depthCount}}
        {{this.measure}}
        {{on "keydown" this.key}}
        {{on "wheel" this.wheel}}
      >
        {{#each this.layout.bars key="node.id" as |bar|}}
          <button
            type="button"
            class="bd-fb"
            style={{bar.style}}
            data-id={{bar.node.id}}
            data-test-flame-bar={{bar.node.name}}
            data-service={{bar.node.service}}
            data-depth={{bar.node.depth}}
            data-start={{bar.start}}
            data-end={{bar.end}}
            data-error={{if bar.node.error "true"}}
            data-dim={{if (this.isDim bar.node) "true"}}
            data-crit={{if (this.isCritical bar.node) "true"}}
            data-selected={{if (eq bar.node.id @selected) "true"}}
            aria-pressed={{if (eq bar.node.id @selected) "true" "false"}}
            tabindex={{if (eq bar.node.id this.tabStop) "0" "-1"}}
            {{on "click" (fn this.select bar.node)}}
            {{on "dblclick" (fn this.zoomTo bar.node)}}
          ><BarText @bar={{bar}} /></button>
        {{/each}}
        {{#each this.layout.merged as |m|}}
          <button
            type="button"
            class="bd-fb bd-fb-merged"
            style={{this.mergedStyle m}}
            data-merged="true"
            data-depth={{m.depth}}
            data-test-flame-bar="{{m.count}} small spans"
            aria-label="{{m.count}} small spans: zoom in"
            tabindex="-1"
            {{on "click" (fn this.zoomMerged m)}}
          ></button>
        {{/each}}
      </div>
    </div>
  </template>
}
