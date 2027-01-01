import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { on } from '@ember/modifier'
import { fn } from '@ember/helper'
import { htmlSafe } from '@ember/template'
import { modifier } from 'ember-modifier'

import type { ReplayClock } from '../replay-clock.ts'
import { clockText, timeWords } from '../replay-index.ts'
import type { Marker, Period } from '../replay-index.ts'

/** With more markers than this, markers of one kind closer than 4 px merge into one (FR-3). */
const MERGE_AFTER = 200
const MERGE_PX = 4

/** A marker on the timeline: one or more markers of one kind at one place. */
interface Mark extends Marker {
  count: number
  label: string
}

const LABELS: Record<Marker['kind'], string> = {
  navigation: 'Navigation',
  input: 'Click or input',
  failed: 'Failed request',
  error: 'Error',
  signal: 'Rage or dead click',
}

const percent = (time: number, duration: number) =>
  duration > 0 ? Math.min(100, Math.max(0, (time / duration) * 100)) : 0

/**
 * The timeline of the replay (FR-3): a seek slider with the played part, a thumb and markers.
 * It shades the time with no activity, with the tab hidden, and with no data. Hover or focus on
 * a marker shows its time and summary. A click on the track seeks and keeps the play state.
 */
export default class ReplayTimeline extends Component<{
  Element: HTMLDivElement
  Args: {
    clock: ReplayClock
    /** Called with the row of a marker when the user picks it. */
    onMarker?: (rowId: string) => void
  }
}> {
  @tracked width = 800
  @tracked tip: Mark | null = null

  measure = modifier((element: HTMLElement) => {
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const width = element.clientWidth || 800
        if (width !== this.width) this.width = width
      })
    })
    observer.observe(element)
    this.width = element.clientWidth || 800
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  })

  get index() {
    return this.args.clock.index
  }

  get duration() {
    return this.args.clock.duration
  }

  /** The markers, merged when there are more than 200. */
  get marks(): Mark[] {
    const all = this.index.markers
    const label = (m: Marker, count: number) =>
      `${clockText(m.time)} · ${m.text}${count > 1 ? ` and ${count - 1} more` : ''}`
    if (all.length <= MERGE_AFTER) return all.map(m => ({ ...m, count: 1, label: label(m, 1) }))
    const merged: Mark[] = []
    const lastOf = new Map<string, Mark>()
    for (const m of all) {
      const x = (percent(m.time, this.duration) / 100) * this.width
      const last = lastOf.get(m.kind)
      if (last && x - (percent(last.time, this.duration) / 100) * this.width < MERGE_PX) {
        last.count++
        last.label = label(last, last.count)
        continue
      }
      const mark = { ...m, count: 1, label: label(m, 1) }
      merged.push(mark)
      lastOf.set(m.kind, mark)
    }
    return merged
  }

  get shades(): { kind: string; title: string; style: ReturnType<typeof htmlSafe> }[] {
    const shade = (kind: string, title: (p: Period) => string) => (p: Period) => ({
      kind,
      title: title(p),
      style: htmlSafe(
        `left:${percent(p.from, this.duration)}%;width:${percent(p.to - p.from, this.duration)}%`,
      ),
    })
    return [
      ...this.index.inactive.map(shade('idle', () => 'No activity')),
      ...this.index.hidden.map(shade('hidden', () => 'Tab hidden')),
      ...this.index.gaps.map(
        shade('gap', p => `Data missing for ${Math.round((p.to - p.from) / 1000)} s`),
      ),
    ]
  }

  get playedStyle() {
    return htmlSafe(`width:${percent(this.args.clock.time, this.duration)}%`)
  }

  get thumbStyle() {
    return htmlSafe(`left:${percent(this.args.clock.time, this.duration)}%`)
  }

  markStyle = (m: Mark) => htmlSafe(`left:${percent(m.time, this.duration)}%`)

  get tipStyle() {
    return htmlSafe(`left:${percent(this.tip?.time ?? 0, this.duration)}%`)
  }

  get valueText() {
    return `${timeWords(this.args.clock.time)} of ${timeWords(this.duration)}`
  }

  get seconds() {
    return Math.round(this.args.clock.time / 100) / 10
  }

  get max() {
    return Math.round(this.duration / 100) / 10
  }

  /** A click on the track goes to that part of the duration (FR-3). */
  seekFromPointer = (event: PointerEvent) => {
    const target = event.target as HTMLElement
    if (target.closest('[data-test-marker]')) return
    const track = event.currentTarget as HTMLElement
    const box = track.getBoundingClientRect()
    if (!box.width) return
    const share = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width))
    this.args.clock.seek(share * this.duration)
  }

  pick = (m: Mark) => {
    this.args.clock.seek(m.time)
    this.args.onMarker?.(m.rowId)
  }

  show = (m: Mark) => (this.tip = m)
  hide = () => (this.tip = null)

  get endNote() {
    if (this.index.stopReason === 'consent') return 'Recording stopped: consent withdrawn'
    return ''
  }

  <template>
    <div class="bd-timeline" data-test-timeline {{this.measure}} ...attributes>
      {{! eslint-disable-next-line ember/template-no-pointer-down-event-binding -- the seek starts at pointerdown; the keyboard uses the buttons and keys of the player }}
      <div class="bd-timeline-track" data-test-timeline-track {{on "pointerdown" this.seekFromPointer}}>
        <span class="bd-timeline-rail"></span>
        {{#each this.shades as |s|}}
          <span class="bd-timeline-shade" data-kind={{s.kind}} data-test-shade={{s.kind}} title={{s.title}} style={{s.style}}><span class="bd-visually-hidden">{{s.title}}</span></span>
        {{/each}}
        <span class="bd-timeline-played" style={{this.playedStyle}}></span>
        {{#each this.marks as |m|}}
          <button
            type="button"
            class="bd-timeline-mark"
            data-kind={{m.kind}}
            data-test-marker={{m.kind}}
            aria-label={{m.label}}
            style={{this.markStyle m}}
            {{on "click" (fn this.pick m)}}
            {{on "pointerenter" (fn this.show m)}}
            {{on "pointerleave" this.hide}}
            {{on "focus" (fn this.show m)}}
            {{on "blur" this.hide}}
          ></button>
        {{/each}}
        <span
          class="bd-timeline-thumb"
          role="slider"
          tabindex="0"
          aria-label="Seek"
          aria-valuemin="0"
          aria-valuemax={{this.max}}
          aria-valuenow={{this.seconds}}
          aria-valuetext={{this.valueText}}
          data-test-seek
          style={{this.thumbStyle}}
        ></span>
        {{#if this.tip}}
          <span class="bd-timeline-tip" role="tooltip" data-test-marker-tip style={{this.tipStyle}}>{{this.tip.label}}</span>
        {{/if}}
      </div>
      {{#if this.endNote}}
        <p class="bd-timeline-end" data-test-timeline-end>{{this.endNote}}</p>
      {{/if}}
      <div class="bd-timeline-legend" aria-hidden="true">
        {{#each-in LABELS as |kind text|}}
          <span><i data-kind={{kind}}></i>{{text}}</span>
        {{/each-in}}
      </div>
    </div>
  </template>
}
