import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { fn } from '@ember/helper'
import { on } from '@ember/modifier'
import type { CodeFrame, CodeHostKind } from '@benchdog-ts/core'

import CodeLink from './code-link.gts'
import Segmented from './segmented.gts'
import { libraryName } from '../code-links.ts'
import type { ReleaseCode } from '../code-links.ts'

/** A backend exception of the same trace (FR-16). */
export interface StackCause {
  service: string
  release: string
  releaseCode: ReleaseCode | null
  type: string
  message: string
  frames: CodeFrame[]
}

/** One row of a stack: a frame, or a run of library frames. */
interface StackRow {
  frame?: CodeFrame
  /** The index of the frame in the stack, for the open context lines. */
  index: number
  /** A run of library frames: the count and the libraries. */
  library?: { count: number; names: string }
}

const MODES = [
  { value: 'app', label: 'In app' },
  { value: 'all', label: 'All frames' },
  { value: 'raw', label: 'Raw' },
]

const eq = (a: unknown, b: unknown) => a === b
const lineNumber = (start: number, offset: number) => start + offset
const hasToggle = (stack: string, frame: CodeFrame) => stack === 'main' && Boolean(frame.context)

/** The rows of the frames: in "In app", library frames between app frames are one row. */
function stackRows(frames: readonly CodeFrame[], all: boolean): StackRow[] {
  if (all) return frames.map((frame, index) => ({ frame, index }))
  const rows: StackRow[] = []
  let run: CodeFrame[] = []
  const flush = (index: number) => {
    if (!run.length) return
    const names = [...new Set(run.map(f => libraryName(f.file ?? f.module ?? '')))]
    rows.push({ index, library: { count: run.length, names: names.join(', ') } })
    run = []
  }
  frames.forEach((frame, index) => {
    if (frame.inApp) {
      flush(index)
      rows.push({ frame, index })
    } else run.push(frame)
  })
  flush(frames.length)
  return rows
}

/** The kind of the libraries of a run: `node_modules`, `gems` or `site-packages`. */
const libraryKind = (rows: readonly CodeFrame[]) => {
  const file = rows[0]?.file ?? ''
  return file.includes('node_modules') ? 'node_modules' : file.includes('gems/') ? 'gems' : 'libraries'
}

interface Signature {
  Element: HTMLElement
  Args: {
    type: string
    message: string
    frames: CodeFrame[]
    /** The stack text, for "Raw". */
    raw: string
    service: string
    release: string
    releaseCode: ReleaseCode | null
    hosts?: Record<string, CodeHostKind>
    /** The backend exceptions of the same trace. */
    causes?: StackCause[]
  }
}

interface FrameArgs {
  view: StackView
  /** The frames of the stack. */
  frames: readonly CodeFrame[]
  /** The stack: `main`, or the service of a cause. Only a frame of `main` has a "Code" button. */
  stack: string
  release: string
  releaseCode: ReleaseCode | null
  hosts: Record<string, CodeHostKind> | undefined
}

const FrameHead: TOC<{ Args: FrameArgs & { frame: CodeFrame; index: number } }> = <template>
  <div class="bd-frame-row">
    <span class="bd-frame-fn bd-mono" data-test-frame-function>{{if @frame.function @frame.function "?"}}</span>
    {{#if @frame.file}}<CodeLink @file={{@frame.file}} @line={{@frame.line}} @release={{@releaseCode}} @releaseName={{@release}} @hosts={{@hosts}} />{{/if}}
    {{#if @frame.inApp}}<span class="bd-pill" data-test-in-app>in app</span>{{/if}}
    {{#if (hasToggle @stack @frame)}}
      <button type="button" class="bd-button-link bd-frame-code" aria-expanded={{if (@view.isOpen @frames @index) "true" "false"}} {{on "click" (fn @view.toggle @frames @index)}}>Code</button>
    {{/if}}
  </div>
</template>

const ContextLines: TOC<{ Args: { context: NonNullable<CodeFrame['context']>; name: string | undefined; main: boolean } }> = <template>
  <div class="bd-code" role="group" tabindex="0" aria-label="Code of {{@name}}">
    {{#each @context.lines as |text i|}}
      {{#let (lineNumber @context.start i) as |n|}}
        <div data-test-context-line={{if @main ""}} data-line={{n}} data-hit={{if (eq n @context.hit) "true"}}><span>{{n}}</span><span>{{text}}</span></div>
      {{/let}}
    {{/each}}
  </div>
</template>

const Frame: TOC<{ Args: FrameArgs & { frame: CodeFrame; index: number } }> = <template>
  <li class="bd-frame" data-test-frame>
    <FrameHead @view={{@view}} @frames={{@frames}} @stack={{@stack}} @frame={{@frame}} @index={{@index}} @release={{@release}} @releaseCode={{@releaseCode}} @hosts={{@hosts}} />
    {{#if @frame.context}}
      {{#if (@view.isOpen @frames @index)}}
        <ContextLines @context={{@frame.context}} @name={{@frame.function}} @main={{eq @stack "main"}} />
      {{/if}}
    {{/if}}
  </li>
</template>

/** The rows of one stack. */
const Frames: TOC<{ Args: FrameArgs }> = <template>
  {{#each (@view.rows @frames) as |row|}}
    {{#if row.library}}
      <li class="bd-frame" data-library data-test-frame><span data-test-frame-summary>{{row.library.count}} frames in {{@view.kind @frames row}} ({{row.library.names}})</span></li>
    {{else if row.frame}}
      <Frame @view={{@view}} @frames={{@frames}} @stack={{@stack}} @frame={{row.frame}} @index={{row.index}} @release={{@release}} @releaseCode={{@releaseCode}} @hosts={{@hosts}} />
    {{/if}}
  {{/each}}
</template>

const Cause: TOC<{ Args: { view: StackView; cause: StackCause; hosts: Record<string, CodeHostKind> | undefined } }> = <template>
  <section class="bd-cause" data-test-cause>
    <p class="bd-cause-title" data-test-cause-title>Caused by a backend error in the same trace: <b class="bd-mono">{{@cause.type}}</b>: {{@cause.message}} ({{@cause.service}})</p>
    <ol class="bd-frames">
      <Frames @view={{@view}} @frames={{@cause.frames}} @stack={{@cause.service}} @release={{@cause.release}} @releaseCode={{@cause.releaseCode}} @hosts={{@hosts}} />
    </ol>
  </section>
</template>

/**
 * The stack of an error (FR-16): the frames as rows with the function, the code link and an "in
 * app" badge. "In app" collapses the library frames into one row; "All frames" shows them; "Raw"
 * shows the stack text. The first in-app frame shows its context lines; a click on another frame
 * with context lines opens them. The causes are the exceptions of other services in the same
 * trace.
 */
export default class StackView extends Component<Signature> {
  @tracked mode = 'app'
  /** The frames of the main stack that the user opened or closed, by index. */
  @tracked flipped: { frames: readonly CodeFrame[]; indexes: Set<number> } | null = null

  setMode = (mode: string) => (this.mode = mode)

  rows = (frames: readonly CodeFrame[]) => stackRows(frames, this.mode === 'all')

  kind = (frames: readonly CodeFrame[], row: StackRow) =>
    libraryKind(frames.slice(row.index - (row.library?.count ?? 0), row.index))

  /** The flipped frames of a stack. A new stack starts with none, and a cause has no button. */
  #flippedOf(frames: readonly CodeFrame[]): Set<number> {
    return this.flipped?.frames === frames ? this.flipped.indexes : new Set()
  }

  /** The first in-app frame with context lines is open, until the user closes it. */
  isOpen = (frames: readonly CodeFrame[], index: number) => {
    const first = index === frames.findIndex(f => f.inApp && f.context)
    return first !== this.#flippedOf(frames).has(index)
  }

  toggle = (frames: readonly CodeFrame[], index: number) => {
    const indexes = new Set(this.#flippedOf(frames))
    if (!indexes.delete(index)) indexes.add(index)
    this.flipped = { frames, indexes }
  }

  <template>
    <section class="bd-stack-view" aria-label="Stack trace" data-test-stack-view ...attributes>
      <header class="bd-stack-head">
        <p class="bd-stack-title"><b class="bd-mono">{{@type}}</b>: {{@message}} <span class="bd-muted">· {{@service}}{{#if @release}} {{@release}}{{/if}}</span></p>
        <Segmented aria-label="Frames" @value={{this.mode}} @options={{MODES}} @onChange={{this.setMode}} data-test-stack-modes />
      </header>
      {{#if (eq this.mode "raw")}}
        <pre class="bd-stack" aria-label="Raw stack trace" data-test-stack-raw>{{@raw}}</pre>
      {{else}}
        <ol class="bd-frames" data-test-stack-frames>
          <Frames @view={{this}} @frames={{@frames}} @stack="main" @release={{@release}} @releaseCode={{@releaseCode}} @hosts={{@hosts}} />
        </ol>
        {{#each @causes as |cause|}}
          <Cause @view={{this}} @cause={{cause}} @hosts={{@hosts}} />
        {{/each}}
      {{/if}}
    </section>
  </template>
}
