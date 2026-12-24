import { tracked } from '@glimmer/tracking'

import type { ReplayIndex } from './replay-index.ts'

/** The part of the rrweb `Replayer` that the clock drives. A test can give a fake. */
export interface ReplayDriver {
  play(timeOffset?: number): void
  pause(timeOffset?: number): void
  getCurrentTime(): number
  setConfig(config: { speed?: number; mouseTail?: false | MouseTrail }): void
}

/** How rrweb draws the trail of the mouse ("Mouse trail", FR-4): a short, thin line. */
export interface MouseTrail {
  duration: number
  lineCap: string
  lineWidth: number
  strokeStyle: string
}

/** The trail of the mouse: 0.5 s, in the blue of the cursor ripple of rrweb. */
export const MOUSE_TRAIL: MouseTrail = {
  duration: 500,
  lineCap: 'round',
  lineWidth: 3,
  strokeStyle: 'rgba(73, 80, 246, 0.6)',
}

/** The speeds of the player. */
export const SPEEDS = [0.5, 1, 2, 4, 8] as const
export type Speed = (typeof SPEEDS)[number]

const SPEED_KEY = 'benchdog.replay.speed'
const SKIP_KEY = 'benchdog.replay.skip'
const TRAIL_KEY = 'benchdog.replay.trail'

/** The browser storage, or `null` when it fails (a private window, blocked site data). */
const storage = (): Storage | null => {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/**
 * The one clock of the replay page. The player owns it, and each panel reads `time`. It drives
 * the rrweb Replayer: `play(t)` and `pause(t)` seek (the Replayer has no `goto`). The speed and
 * the skip choice stay for the next replay in the browser.
 */
export class ReplayClock {
  /** Replay time, in ms. */
  @tracked time = 0
  @tracked playing = false
  @tracked speed: Speed = 1
  @tracked skip = true
  /** Draw the trail of the mouse on the stage. Off at first; the browser keeps the choice. */
  @tracked trail = false
  /** A short message on the stage: "Skipping inactivity", or `''`. */
  @tracked message = ''
  /** The last seek, for the polite live region: one message for each seek, not each frame. */
  @tracked announcement = ''

  /**
   * The iframe of the Replayer, for the Elements tab. `frameVersion` changes when the frame shows
   * a new time while the player is paused, so the tab reads the tree again then, not on each
   * frame.
   */
  @tracked frame: HTMLIFrameElement | null = null
  @tracked frameVersion = 0

  driver: ReplayDriver | null = null

  constructor(readonly index: ReplayIndex) {
    const store = storage()
    try {
      const speed = Number(store?.getItem(SPEED_KEY))
      if ((SPEEDS as readonly number[]).includes(speed)) this.speed = speed as Speed
      const skip = store?.getItem(SKIP_KEY)
      if (skip === 'false') this.skip = false
      this.trail = store?.getItem(TRAIL_KEY) === 'true'
    } catch {
      // No storage: the defaults.
    }
  }

  get duration(): number {
    return this.index.duration
  }

  /** Connects the Replayer, and shows the frame at the time of the clock. */
  attach(driver: ReplayDriver): void {
    this.driver = driver
    driver.setConfig({ speed: this.speed })
    if (this.playing) driver.play(this.time)
    else driver.pause(this.time)
    this.frameVersion++
  }

  play(): void {
    if (this.time >= this.duration) this.time = 0
    this.playing = true
    this.driver?.play(this.time)
  }

  pause(): void {
    this.sync()
    this.playing = false
    this.driver?.pause(this.time)
    this.frameVersion++
  }

  toggle(): void {
    if (this.playing) this.pause()
    else this.play()
  }

  /** Goes to a time, and keeps the play state. */
  seek(time: number): void {
    this.time = Math.min(Math.max(0, time), this.duration)
    this.message = ''
    if (this.playing) {
      this.driver?.play(this.time)
    } else {
      this.driver?.pause(this.time)
      this.frameVersion++
    }
    this.announcement = `At ${this.timeText}`
  }

  /** Goes to a time and pauses there. */
  pauseAt(time: number): void {
    this.playing = false
    this.seek(time)
  }

  /** Moves the time by `ms` (negative to go back). */
  step(ms: number): void {
    this.sync()
    this.seek(this.time + ms)
  }

  setSpeed(speed: Speed): void {
    this.speed = speed
    this.driver?.setConfig({ speed })
    try {
      storage()?.setItem(SPEED_KEY, String(speed))
    } catch {
      // No storage: the choice stays for this replay only.
    }
  }

  /** The next or the previous speed of {@link SPEEDS}. */
  shiftSpeed(by: 1 | -1): void {
    const at = SPEEDS.indexOf(this.speed) + by
    if (at >= 0 && at < SPEEDS.length) this.setSpeed(SPEEDS[at]!)
  }

  /** Turns the trail of the mouse on or off, and keeps the choice in the browser (FR-4). */
  setTrail(on: boolean): void {
    this.trail = on
    this.driver?.setConfig({ mouseTail: on ? MOUSE_TRAIL : false })
    try {
      storage()?.setItem(TRAIL_KEY, String(on))
    } catch {
      // No storage: the choice does not stay.
    }
  }

  setSkip(skip: boolean): void {
    this.skip = skip
    try {
      storage()?.setItem(SKIP_KEY, String(skip))
    } catch {
      // No storage.
    }
  }

  /**
   * Reads the time of the Replayer while it plays. Skips an inactive period, and stops at the
   * end. The player calls it on each animation frame.
   */
  tick(): void {
    if (!this.playing || !this.driver) return
    this.sync()
    const idle = this.skip ? this.index.inactiveAt(this.time) : undefined
    if (idle) {
      this.message = 'Skipping inactivity'
      this.time = idle.to
      this.driver.play(idle.to)
      return
    }
    if (this.message && !this.index.inactiveAt(this.time)) this.message = ''
    if (this.time >= this.duration) this.#end(this.driver)
  }

  /** Stops at the last frame. */
  #end(driver: ReplayDriver): void {
    this.time = this.duration
    this.playing = false
    driver.pause(this.duration)
    this.frameVersion++
  }

  /**
   * Pauses 5 s before the next signal (an error, a failed request or a frustration signal) that
   * starts more than 5 s after the time now. Gives its row and tab, or `null` when none is left.
   */
  nextSignal(): { rowId: string; tab: 'errors' | 'network' | 'activity' } | null {
    this.sync()
    const next = this.index.signalRows.find(s => s.row.time - 5000 > this.time + 1)
    if (!next) return null
    this.pauseAt(next.row.time - 5000)
    return { rowId: next.row.id, tab: next.tab }
  }

  /** `mm:ss.s / mm:ss.s`. */
  get timeText(): string {
    return `${clock(this.time)} / ${clock(this.duration)}`
  }

  private sync(): void {
    if (this.playing && this.driver)
      this.time = Math.min(this.driver.getCurrentTime(), this.duration)
  }
}

function clock(ms: number): string {
  const tenths = Math.max(0, Math.floor(ms / 100))
  const minutes = Math.floor(tenths / 600)
  return `${String(minutes).padStart(2, '0')}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`
}
