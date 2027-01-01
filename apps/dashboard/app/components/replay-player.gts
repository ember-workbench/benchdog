import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { on } from '@ember/modifier'
import { htmlSafe } from '@ember/template'
import { waitForPromise } from '@ember/test-waiters'
import { modifier } from 'ember-modifier'
import type { Replayer } from '@rrweb/replay'
// The cursor of the user, its click ripple and its trail (FR-4).
import '@rrweb/replay/dist/style.css'

import ReplayControls from './replay-controls.gts'
import ReplayTimeline from './replay-timeline.gts'
import { MOUSE_TRAIL, ReplayClock } from '../replay-clock.ts'
import { ReplayIndex } from '../replay-index.ts'
import type { DataGap } from '../replay-index.ts'

/** A key that the player takes (FR-4). Only with focus in the player, never in a text field. */
const TEXT_FIELD = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]'

/**
 * Plays a session replay with the `Replayer` of `@rrweb/replay` (DEC-7), in its own sandboxed
 * iframe. rrweb loads only when a replay page opens. The stage scales the frame to fit its width
 * and its height, at the aspect of the recorded viewport and never above 100% (FR-1, FR-17). A URL bar shows the URL at
 * the playhead. The text and the inputs are masked: the page masked them before the chunks left.
 *
 * The page gives `@clock` to share the playhead with the inspector. With no clock, the player
 * makes its own.
 */
export default class ReplayPlayer extends Component<{
  Element: HTMLElement
  Args: {
    events: unknown[]
    gaps?: DataGap[]
    clock?: ReplayClock
    /** The replay is longer than the player can load (NFR-1). */
    truncated?: boolean
    /** Fit the frame to the height of the stage too, in a panel of fixed height (FR-17). */
    fitHeight?: boolean
    /** Called with the row and the tab of the next signal, or of a marker. */
    onSelect?: (target: { rowId: string; tab?: string }) => void
  }
}> {
  @tracked ready = false
  @tracked failed = false
  @tracked scale = 1
  @tracked stageWidth = 0
  @tracked stageHeight = 0
  @tracked size: { width: number; height: number } | null = null
  replayer: Replayer | undefined
  private ownClock: ReplayClock | undefined
  private section: HTMLElement | undefined

  get clock(): ReplayClock {
    if (this.args.clock) return this.args.clock
    // eslint-disable-next-line ember/no-side-effects -- only this getter reads the field: it is a cache
    this.ownClock ??= new ReplayClock(new ReplayIndex(this.args.events, this.args.gaps ?? []))
    return this.ownClock
  }

  get index() {
    return this.clock.index
  }

  get viewport() {
    return this.size ?? this.index.viewportAt(this.clock.time)
  }

  get url() {
    return this.index.urlAt(this.clock.time)
  }

  get scaleText() {
    const v = this.viewport
    return v ? `${v.width} × ${v.height} · ${Math.round(this.scale * 100)}%` : ''
  }

  get frameStyle() {
    const v = this.viewport
    if (!v) return htmlSafe('')
    return htmlSafe(
      `width:${v.width}px;height:${v.height}px;transform:scale(${this.scale});transform-origin:0 0`,
    )
  }

  get boxStyle() {
    const v = this.viewport
    if (!v) return htmlSafe('')
    return htmlSafe(`width:${Math.round(v.width * this.scale)}px;height:${Math.round(v.height * this.scale)}px`)
  }

  get atEnd() {
    return this.ready && this.clock.time >= this.clock.duration
  }

  /**
   * Fits the frame in the stage (FR-1, FR-17): the smaller of the width and the height of the
   * stage over those of the viewport, and never above 100%. With no `@fitHeight`, or a stage
   * with no height yet, it fits the width only.
   */
  fit = () => {
    const v = this.viewport
    if (!v || !this.stageWidth) return
    const byHeight =
      this.args.fitHeight && this.stageHeight > 0 ? this.stageHeight / v.height : 1
    this.scale = Math.min(1, this.stageWidth / v.width, byHeight)
  }

  stage = modifier((element: HTMLElement) => {
    // The next frame sets the size: a change of the size in the callback loops the observer.
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (element.clientWidth === this.stageWidth && element.clientHeight === this.stageHeight)
          return
        this.stageWidth = element.clientWidth
        this.stageHeight = element.clientHeight
        this.fit()
      })
    })
    observer.observe(element)
    this.stageWidth = element.clientWidth
    this.stageHeight = element.clientHeight
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  })

  holder = modifier((element: HTMLElement) => {
    this.section = element
  })

  mount = modifier((element: HTMLElement) => {
    let gone = false
    let frame = 0
    if (!this.index.hasSnapshot) return
    void waitForPromise(
      import('@rrweb/replay').then(async ({ Replayer: Player }) => {
        if (gone) return
        const replayer = new Player(this.args.events as ConstructorParameters<typeof Player>[0], {
          root: element,
          mouseTail: this.clock.trail ? MOUSE_TRAIL : false,
          showWarning: false,
          useVirtualDom: false,
          skipInactive: false,
          triggerFocus: false,
          speed: this.clock.speed,
        })
        replayer.iframe.setAttribute('title', 'Replayed page')
        replayer.iframe.setAttribute('data-test-replay-frame', '')
        replayer.on('resize', (size: unknown) => {
          const s = size as { width: number; height: number }
          this.size = { width: s.width, height: s.height }
          this.fit()
        })
        replayer.on('finish', () => {
          this.clock.playing = false
          this.clock.time = this.clock.duration
        })
        this.replayer = replayer
        // rrweb builds the first frame after a tick.
        await new Promise<void>(resolve => {
          replayer.on('fullsnapshot-rebuilded', () => resolve())
          setTimeout(resolve, 2000)
          this.clock.attach(replayer)
        })
        if (gone) return
        this.fit()
        this.clock.frame = replayer.iframe
        this.clock.frameVersion++
        this.ready = true
        const loop = () => {
          this.clock.tick()
          frame = requestAnimationFrame(loop)
        }
        frame = requestAnimationFrame(loop)
      }),
    )
    return () => {
      gone = true
      cancelAnimationFrame(frame)
      this.clock.driver = null
      this.clock.frame = null
      this.replayer?.destroy()
      this.replayer = undefined
    }
  })

  nextSignal = () => {
    const next = this.clock.nextSignal()
    if (next) this.args.onSelect?.(next)
  }

  pickMarker = (rowId: string) => this.args.onSelect?.({ rowId })

  fullScreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void this.section?.requestFullscreen?.()
  }

  openKeys = () =>
    this.section?.querySelector<HTMLDialogElement>('[data-test-keys-dialog]')?.showModal()

  /** The action of a key of the player (FR-4), or `undefined`. */
  #actionOf(key: string): (() => void) | undefined {
    const clock = this.clock
    const actions: Record<string, () => void> = {
      ' ': () => clock.toggle(),
      k: () => clock.toggle(),
      ArrowLeft: () => clock.step(-5000),
      ArrowRight: () => clock.step(5000),
      j: () => clock.step(-10_000),
      l: () => clock.step(10_000),
      Home: () => clock.seek(0),
      End: () => clock.seek(clock.duration),
      '>': () => clock.shiftSpeed(1),
      '<': () => clock.shiftSpeed(-1),
      n: () => this.nextSignal(),
      f: () => this.fullScreen(),
      '?': () => this.openKeys(),
    }
    return actions[key.length === 1 ? key.toLowerCase() : key] ?? actions[key]
  }

  keydown = (event: KeyboardEvent) => {
    if ((event.target as HTMLElement).closest(TEXT_FIELD)) return
    if (event.ctrlKey || event.metaKey || event.altKey || !this.ready) return
    const action = this.#actionOf(event.key)
    if (!action) return
    // A button gets Space and Enter itself.
    if (event.key === ' ' && (event.target as HTMLElement).closest('button')) return
    event.preventDefault()
    action()
  }

  <template>
    <section
      class="bd-card bd-replay"
      role="region"
      aria-label="Replay player"
      tabindex="-1"
      data-test-replay-player
      {{this.holder}}
      {{on "keydown" this.keydown}}
      ...attributes
    >
      <div class="bd-replay-urlbar">
        <span class="bd-replay-url bd-mono" data-test-replay-url>{{this.url}}</span>
        <span class="bd-replay-scale bd-muted" data-test-replay-scale>{{this.scaleText}}</span>
      </div>
      <div class="bd-replay-stage" data-test-replay-stage {{this.stage}}>
        {{#if this.index.hasSnapshot}}
          <div class="bd-replay-box" style={{this.boxStyle}}>
            <div class="bd-replay-frame" style={{this.frameStyle}} {{this.mount}}></div>
          </div>
          <span class="bd-replay-masknote">Text is masked</span>
          {{#if this.clock.message}}
            <span class="bd-replay-message" data-test-stage-message>{{this.clock.message}}</span>
          {{/if}}
          {{#if this.atEnd}}
            {{#if @truncated}}
              <span class="bd-replay-message" data-test-stage-message>This replay is longer than the player can load</span>
            {{/if}}
          {{/if}}
        {{else}}
          <p class="bd-replay-empty" data-test-stage-message>This replay has no first snapshot</p>
        {{/if}}
      </div>
      <div class="bd-replay-controls">
        <ReplayTimeline @clock={{this.clock}} @onMarker={{this.pickMarker}} />
        <ReplayControls @clock={{this.clock}} @ready={{this.ready}} @onNextSignal={{this.nextSignal}} @onFullScreen={{this.fullScreen}} />
      </div>
      <p class="bd-visually-hidden" aria-live="polite" data-test-replay-announce>{{this.clock.announcement}}</p>
    </section>
  </template>
}
