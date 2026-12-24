import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { on } from '@ember/modifier'
import { fn } from '@ember/helper'
import { service } from '@ember/service'
import { waitForPromise } from '@ember/test-waiters'
import { htmlSafe } from '@ember/template'
import { modifier } from 'ember-modifier'
import { Button, Input } from '@ember-joinery/ember'
import { replayMasked } from '@benchdog-ts/core'
import type { ReplayElement } from '@benchdog-ts/core'

import type { ReplayClock } from '../replay-clock.ts'
import { clockText } from '../replay-index.ts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

/** The attributes that a tree node shows: the ones that name an element. */
const SHOWN = /^(id|class|role|aria-label|name|type|href|hidden|disabled|data-test-.*|data-benchdog-.*)$/

/** One node of the tree: an element of the replayed page. */
interface TreeNode {
  element: Element
  tag: string
  attrs: { name: string; value: string }[]
  /** The text in the element when it has no child element, as recorded (masked). */
  text: string
  children: Element[]
  key: number
}

/** The Harnessed selector of an element, as RUM names elements (`elementName`). */
export function harnessedSelector(target: Element | null): string {
  for (let e = target; e; e = e.parentElement) {
    const test = [...e.attributes].find(a => a.name.startsWith('data-test-'))
    if (test) return `[${test.name}${test.value ? `="${test.value}"` : ''}]`
  }
  if (!target) return 'unknown'
  const tag = target.tagName.toLowerCase()
  const label = target.getAttribute('aria-label')
  return label ? `${tag} "${label}"` : target.id ? `${tag}#${target.id}` : tag
}

/** The elements from the root to an element, for `replayMasked` (OBSERVE.md section 5.2). */
function pathOf(element: Element): ReplayElement[] {
  const path: ReplayElement[] = []
  for (let e: Element | null = element; e; e = e.parentElement) {
    const attrs: Record<string, string> = {}
    for (const a of e.attributes) attrs[a.name] = a.value
    path.unshift({ tag: e.tagName.toLowerCase(), attrs })
  }
  return path
}

/** Whether the text of an element is shown or masked, and why (OBSERVE.md section 5.2). */
export function maskReason(unmask: string[], element: Element): string {
  const path = pathOf(element)
  if (!replayMasked(unmask, path)) {
    for (let i = path.length - 1; i >= 0; i--) {
      const e = path[i]!
      if ('data-benchdog-unmask' in e.attrs) return 'Shown (data-benchdog-unmask)'
      const hit = unmask.find(s => !replayMasked([s], path.slice(0, i + 1)))
      if (hit) return `Shown (on the unmask list: ${hit})`
    }
    return 'Shown'
  }
  const self = path.at(-1)!
  if (self.tag === 'input' && self.attrs.type?.toLowerCase() === 'password') {
    return 'Masked (a password field is always masked)'
  }
  if (self.attrs.autocomplete?.startsWith('cc-')) return 'Masked (a card field is always masked)'
  if (path.some(e => 'data-benchdog-mask' in e.attrs)) return 'Masked (data-benchdog-mask)'
  return 'Masked (all text is masked by default)'
}

let keys = 0

const nodeOf = (element: Element): TreeNode => ({
  element,
  tag: element.tagName.toLowerCase(),
  attrs: [...element.attributes]
    .filter(a => SHOWN.test(a.name))
    // rrweb adds the class `:hover` to show the hover of the user: it is not of the page.
    .map(a => ({
      name: a.name,
      value: a.name === 'class' ? a.value.replace(/(^|\s):hover(?=\s|$)/g, '').trim() : a.value,
    }))
    .filter(a => a.name !== 'class' || a.value !== ''),
  text: element.children.length ? '' : (element.textContent ?? '').trim().slice(0, 40),
  children: [...element.children].filter(c => !['script', 'style', 'link', 'meta'].includes(c.tagName.toLowerCase())),
  key: ++keys,
})

const eq = (a: unknown, b: unknown) => a === b
const indent = (depth: number) => htmlSafe(`padding-left: ${depth}rem`)

const TreeRow: TOC<{ Args: { tree: ReplayElements; row: ReplayElements['rows'][number] } }> = <template>
  <li
    class="bd-tree-node"
    style={{indent @row.depth}}
    data-test-node
    {{on "mouseenter" (fn @tree.outline @row.node.element true)}}
    {{on "mouseleave" (fn @tree.outline @row.node.element false)}}
  >
    {{#if @row.node.children.length}}
      <button type="button" class="bd-tree-toggle" aria-label="Open {{@row.node.tag}}" aria-expanded={{if @row.expanded "true" "false"}} {{on "click" (fn @tree.toggle @row.node.element)}}>{{if @row.expanded "▾" "▸"}}</button>
    {{/if}}
    <button type="button" class="bd-tree-label bd-mono" aria-current={{if (eq @row.node.element @tree.selected) "true"}} data-test-node-label {{on "click" (fn @tree.select @row.node.element)}}>&lt;<span class="bd-tree-tag">{{@row.node.tag}}</span>{{#each @row.node.attrs as |a|}} <span class="bd-tree-attr">{{a.name}}</span>{{#if a.value}}="{{a.value}}"{{/if}}{{/each}}&gt;{{@row.node.text}}</button>
  </li>
</template>

const Facts: TOC<{ Args: { facts: NonNullable<ReplayElements['facts']> } }> = <template>
  <dl class="bd-kv" data-test-element>
    <dt>Element</dt><dd class="bd-mono">{{@facts.tag}}</dd>
    <dt>Harnessed selector</dt><dd class="bd-mono">{{@facts.selector}}</dd>
    <dt>Text</dt><dd>{{@facts.text}}</dd>
    <dt>Size</dt><dd>{{@facts.size}}</dd>
    <dt>Clicks in replay</dt><dd>{{@facts.clicks}}</dd>
  </dl>
</template>

/**
 * The Elements tab (FR-10): the DOM tree of the replayed page at the playhead, from the frame of
 * the Replayer. It reads the tree again when the player pauses, not on each frame. "Pick an
 * element" selects an element with a click in the stage. Hover on a node outlines the element in
 * the stage. The selected element shows its Harnessed selector, if its text is shown or masked and
 * why, its size and position, and its clicks in the replay.
 */
export default class ReplayElements extends Component<{ Args: { clock: ReplayClock } }> {
  @service declare api: ApiService
  @service declare session: SessionService
  @tracked selected: Element | null = null
  @tracked open = new Set<Element>()
  @tracked picking = false
  @tracked find = ''
  @tracked unmask: string[] = []

  loadRules = modifier(() => {
    void waitForPromise(
      this.api
        .observeConfig(this.session.environment)
        .then(config => (this.unmask = config?.rules.unmask ?? []))
        .catch(() => undefined),
    )
  })

  /** The body of the replayed page, read again at each pause (`frameVersion`). */
  get body(): Element | null {
    void this.args.clock.frameVersion
    return this.args.clock.frame?.contentDocument?.body ?? null
  }

  get playing() {
    return this.args.clock.playing
  }

  get root(): TreeNode | null {
    const body = this.body
    return body ? nodeOf(body) : null
  }

  /** The nodes in tree order with their depth: an open node shows its children. */
  get rows(): { node: TreeNode; depth: number; expanded: boolean | undefined }[] {
    const out: { node: TreeNode; depth: number; expanded: boolean | undefined }[] = []
    const walk = (node: TreeNode, depth: number) => {
      const expandable = node.children.length > 0
      const expanded = expandable ? this.open.has(node.element) || depth === 0 : undefined
      out.push({ node, depth, expanded })
      if (expanded) for (const child of node.children) walk(nodeOf(child), depth + 1)
    }
    if (this.root) walk(this.root, 0)
    return out
  }

  get facts() {
    const e = this.selected
    if (!e) return null
    const box = e.getBoundingClientRect()
    const selector = harnessedSelector(e)
    const clicks = this.args.clock.index.clicksOn(selector)
    const rage = this.args.clock.index.signals
      .filter(r => r.selector === selector && r.text.startsWith('Rage'))
      .reduce((n, r) => n + Number(/× (\d+)/.exec(r.text)?.[1] ?? 0), 0)
    return {
      tag: `<${e.tagName.toLowerCase()}${[...e.attributes].filter(a => a.name.startsWith('data-test-')).map(a => ` ${a.name}`).join('')}>`,
      selector,
      text: maskReason(this.unmask, e),
      size: `${Math.round(box.width)} × ${Math.round(box.height)} at ${Math.round(box.left)}, ${Math.round(box.top)}`,
      clicks: `${clicks}${rage ? ` (${rage} in the rage click)` : ''}`,
    }
  }

  get time() {
    return clockText(this.args.clock.time)
  }

  toggle = (element: Element) => {
    const open = new Set(this.open)
    if (open.has(element)) open.delete(element)
    else open.add(element)
    this.open = open
  }

  select = (element: Element) => {
    this.selected = element
    // Open the path to it, so the tree shows it.
    const open = new Set(this.open)
    for (let e: Element | null = element; e; e = e.parentElement) open.add(e)
    this.open = open
  }

  outline = (element: Element, on: boolean) => {
    const style = (element as HTMLElement).style
    if (!style) return
    style.outline = on ? '2px solid #2563eb' : ''
    style.outlineOffset = on ? '2px' : ''
  }

  /** Pick mode: the next click in the stage selects its element. */
  togglePick = () => {
    const frame = this.args.clock.frame
    const doc = frame?.contentDocument
    if (!frame || !doc) return
    if (this.picking) {
      this.#stopPick()
      return
    }
    this.picking = true
    frame.style.pointerEvents = 'auto'
    const pick = (event: MouseEvent) => {
      event.preventDefault()
      event.stopPropagation()
      this.#stopPick()
      if (event.target instanceof doc.defaultView!.Element) this.select(event.target)
    }
    doc.addEventListener('click', pick, true)
    this.#stopPick = () => {
      this.#stopPick = () => {}
      doc.removeEventListener('click', pick, true)
      frame.style.pointerEvents = 'none'
      if (!this.isDestroying) this.picking = false
    }
  }

  /** Ends the pick mode, when it is on. */
  #stopPick = () => {}

  /** Another tab opens: a click in the stage must not select an element. */
  willDestroy() {
    super.willDestroy()
    this.#stopPick()
  }

  /** Finds the first element that matches a CSS selector. */
  findElement = (event: Event) => {
    this.find = (event.target as HTMLInputElement).value
    try {
      const found = this.body?.ownerDocument.querySelector(this.find)
      if (found) this.select(found)
    } catch {
      // Not a CSS selector yet: wait for more text.
    }
  }

  <template>
    <div {{this.loadRules}}></div>
    <div class="bd-inspector-tools">
      <Button @variant="outline" aria-pressed={{if this.picking "true" "false"}} data-test-pick {{on "click" this.togglePick}}>⌖ Pick an element</Button>
      <Input type="search" placeholder="Find by selector" aria-label="Find by selector" value={{this.find}} {{on "input" this.findElement}} />
    </div>
    {{#if this.root}}
      <p class="bd-inspector-note">The page at {{this.time}}{{if this.playing " (the tree changes when the player pauses)"}}. Text is masked as recorded.</p>
      <ul class="bd-tree" aria-label="The page at {{this.time}}" data-test-tree>
        {{#each this.rows as |r|}}
          <TreeRow @tree={{this}} @row={{r}} />
        {{/each}}
      </ul>
    {{else}}
      <p class="bd-inspector-note" data-test-empty>The page is not built yet. Play the replay or wait for the first frame.</p>
    {{/if}}
    {{#if this.facts}}
      <h2 class="bd-inspector-head">Selected element</h2>
      <Facts @facts={{this.facts}} />
    {{/if}}
  </template>
}
