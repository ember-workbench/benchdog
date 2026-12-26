import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { on } from '@ember/modifier'
import type { WithBoundArgs } from '@glint/template'
import { Inspector, Tabs, type InspectorPaneParts, type TabsYield } from '@ember-joinery/ember'
import { modifier } from 'ember-modifier'

/** An element that uses a key for itself: a field, a button, a link or a menu. */
const OWNS_KEYS = 'input, textarea, select, button, a[href], [contenteditable], [role="menu"], [role="listbox"]'

/**
 * A list and its inspector (the console workspace PRD, FR-1 to FR-3, NFR-2): the Joinery
 * `<Inspector @name="list">`. The `list` block is the centre pane. The `pane` block shows the
 * selected row, and is there only while a row is selected.
 *
 * Keys, with the focus in the list or the pane: Esc closes the pane, J and K select the next and
 * the previous row of `@ids`, and Enter in the pane opens the full page (`@onOpen`). Below 768 px
 * the pane is a bottom sheet, which closes itself on Esc.
 *
 *   <ListInspector @label="Issue" @selected={{sel}} @ids={{ids}} @onSelect={{select}}
 *     @onClose={{close}} @onOpen={{open}}>
 *     <:list>…grid…</:list>
 *     <:pane as |pane Header|>
 *       <Header @title="TypeError No user" @badge="open" @tabs={{tabs}} @tab={{tab}} @onTabChange={{setTab}}>
 *         <:actions>…buttons…</:actions>
 *         <:tab as |id|>…the panel of the tab `id`…</:tab>
 *       </Header>
 *     </:pane>
 *   </ListInspector>
 *
 * The `pane` block yields the Joinery pane parts and `Header`: the `InspectorHeader` of the pane,
 * with its close and open icons bound to `@onClose` and `@onOpen`.
 */
export default class ListInspector extends Component<{
  Element: HTMLDivElement
  Args: {
    /** The name of the pane for assistive technology, such as `Issue`. */
    label: string
    /** The id of the selected row, or `''`. */
    selected: string
    /** The ids of the rows in list order, for J and K. */
    ids: readonly string[]
    onSelect: (id: string) => void
    onClose: () => void
    /** Opens the full page of the selected row. */
    onOpen?: () => void
  }
  Blocks: {
    list: []
    pane: [InspectorPaneParts, WithBoundArgs<typeof InspectorHeader, 'pane' | 'onClose' | 'onOpen'>]
  }
}> {
  get isOpen() {
    return Boolean(this.args.selected)
  }

  change = (open: boolean) => {
    if (!open) this.args.onClose()
  }

  /** The row that the sheet of a phone opened for, and `true` while the sheet is open. */
  #sheet = { row: '', open: false }

  /**
   * In a narrow window the pane is a sheet, and Joinery keeps the state of the sheet: it does not
   * read `@open`, and does not call `@onOpenChange`. So a new selected row opens the sheet here, and
   * a sheet that the user closed clears the selected row.
   */
  syncSheet = modifier(
    (
      _element: HTMLElement,
      [isCompact, open, selected, setOpen]: [boolean, boolean, string, (open: boolean) => void],
    ) => {
      const last = this.#sheet
      this.#sheet = { row: isCompact ? selected : '', open: isCompact && open }
      if (!isCompact) return
      // After this render, which has read the state already.
      if (selected && last.row !== selected) queueMicrotask(() => setOpen(true))
      else if (!selected && open) queueMicrotask(() => setOpen(false))
      else if (selected && last.open && !open) queueMicrotask(() => this.args.onClose())
    },
  )

  move(step: number) {
    const { ids, selected } = this.args
    if (!ids.length) return
    const at = ids.indexOf(selected)
    const next = at < 0 ? (step > 0 ? 0 : ids.length - 1) : at + step
    if (next >= 0 && next < ids.length) this.args.onSelect(ids[next]!)
  }

  keydown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
    if (event.key === 'Escape' && this.isOpen) {
      event.preventDefault()
      this.args.onClose()
      return
    }
    const target = event.target as HTMLElement
    if (!target.closest(OWNS_KEYS)) this.#listKey(event, target)
  }

  /** J, K and Enter, with the focus on no field, button or link. */
  #listKey(event: KeyboardEvent, target: HTMLElement) {
    const key = event.key.toLowerCase()
    if (key === 'j' || key === 'k') {
      event.preventDefault()
      this.move(key === 'j' ? 1 : -1)
    } else if (event.key === 'Enter' && target.closest('[data-jn-inspector-pane]')) {
      event.preventDefault()
      this.args.onOpen?.()
    }
  }

  <template>
    <Inspector
      @name="list"
      @open={{this.isOpen}}
      @onOpenChange={{this.change}}
      @resizable={{true}}
      @defaultWidth={{380}}
      @maxWidth={{640}}
      @cookieName={{false}}
      class="bd-list-inspector"
      data-test-list-inspector
      {{on "keydown" this.keydown}}
      ...attributes
      as |inspector|
    >
      <inspector.Content class="bd-list-inspector-content" {{this.syncSheet inspector.isCompact inspector.open @selected inspector.setOpen}}>{{yield to="list"}}</inspector.Content>
      {{#if this.isOpen}}
        <inspector.Pane @label={{@label}} class="bd-list-inspector-pane" tabindex="-1" as |pane|>
          {{yield pane (component InspectorHeader pane=pane onClose=@onClose onOpen=@onOpen) to="pane"}}
        </inspector.Pane>
      {{/if}}
    </Inspector>
  </template>
}

/** A tab of the inspector: its id (the value of the `tab` query parameter) and its label. */
export interface InspectorTab {
  id: string
  label: string
}

interface HeaderSignature {
  Args: {
    /** @internal Bound by `ListInspector`. */
    pane: InspectorPaneParts
    /** @internal Bound by `ListInspector`: the close icon. */
    onClose: () => void
    /** @internal Bound by `ListInspector`: the "open as a page" icon shows when it is set. */
    onOpen?: () => void
    /** The title, when the `title` block does not give it. */
    title?: string
    /** The state badge before the title, such as `open`, and its tone (`on` or `off`). */
    badge?: string
    tone?: string
    /** The tabs. With tabs, the `tab` block gives the panel of the selected tab. */
    tabs?: readonly InspectorTab[]
    /** The id of the selected tab. The page keeps it in a query parameter, so links keep it. */
    tab?: string
    onTabChange?: (id: string) => void
  }
  Blocks: { title: []; actions: []; tab: [string] }
}

const HeaderRow: TOC<{
  Args: HeaderSignature['Args'] & { list?: TabsYield; hasTitle: boolean; hasActions: boolean }
  Blocks: HeaderSignature['Blocks']
}> =
  <template>
    <@pane.Header class="bd-inspector-header" data-test-inspector-header>
      <div class="bd-inspector-title-row">
        {{#if @badge}}<span class="bd-pill" data-tone={{@tone}} data-test-inspector-badge>{{@badge}}</span>{{/if}}
        <@pane.Title class="bd-inspector-title">{{#if @hasTitle}}{{yield to="title"}}{{else}}{{@title}}{{/if}}</@pane.Title>
        {{#if @onOpen}}
          <button type="button" class="bd-icon-button" aria-label="Open as a page" title="Open as a page (↵)" {{on "click" @onOpen}}>
            <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M11 4h5v5M16 4l-7 7M14 12v4H4V6h4" /></svg>
          </button>
        {{/if}}
        <button type="button" class="bd-icon-button" aria-label="Close the inspector" title="Close the inspector (Esc)" {{on "click" @onClose}}>
          <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" /></svg>
        </button>
      </div>
      {{#if @hasActions}}
        <div class="bd-inspector-actions">{{yield to="actions"}}</div>
      {{/if}}
      {{#if @list}}
        <@list.List @variant="line" class="bd-inspector-tabs" aria-label="Sections">
          {{#each @tabs as |tab|}}
            <@list.Trigger @value={{tab.id}}>{{tab.label}}</@list.Trigger>
          {{/each}}
        </@list.List>
      {{/if}}
    </@pane.Header>
  </template>

/**
 * The header of the inspector (FR-11 of the console workspace PRD): the state badge, the title,
 * the "open as a page" icon, the close icon, the actions of the row and the tabs. `ListInspector`
 * yields it bound to its pane; see the example there.
 */
export const InspectorHeader: TOC<HeaderSignature> = <template>
  {{#if @tabs.length}}
    <Tabs @value={{@tab}} @onValueChange={{@onTabChange}} class="bd-inspector-tabset" as |t|>
      <HeaderRow
        @pane={{@pane}} @onClose={{@onClose}} @onOpen={{@onOpen}} @title={{@title}} @badge={{@badge}}
        @tone={{@tone}} @tabs={{@tabs}} @list={{t}} @hasTitle={{has-block "title"}} @hasActions={{has-block "actions"}}
      >
        <:title>{{yield to="title"}}</:title>
        <:actions>{{yield to="actions"}}</:actions>
      </HeaderRow>
      {{#each @tabs as |tab|}}
        <t.Content @value={{tab.id}} class="bd-inspector-panel">
          <@pane.Body class="bd-inspector-body">{{yield tab.id to="tab"}}</@pane.Body>
        </t.Content>
      {{/each}}
    </Tabs>
  {{else}}
    <HeaderRow
      @pane={{@pane}} @onClose={{@onClose}} @onOpen={{@onOpen}} @title={{@title}} @badge={{@badge}}
      @tone={{@tone}} @hasTitle={{has-block "title"}} @hasActions={{has-block "actions"}}
    >
      <:title>{{yield to="title"}}</:title>
      <:actions>{{yield to="actions"}}</:actions>
    </HeaderRow>
  {{/if}}
</template>
