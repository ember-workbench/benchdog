import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { on } from '@ember/modifier'
import { Input } from '@ember-joinery/ember'
import type { Reference, References } from '@benchdog-ts/admin-api'

import { EDITORS, editorLink, isEditor } from '../editor-links.ts'
import type { EditorId } from '../editor-links.ts'

const EDITOR_KEY = 'benchdog.editor'
const ROOT_KEY = 'benchdog.root'

// The browser can refuse storage (private mode, blocked site data). The page works without it.
function load(key: string): string | null {
  try {
    return globalThis.localStorage.getItem(key)
  } catch {
    return null
  }
}

function save(key: string, value: string): void {
  try {
    globalThis.localStorage.setItem(key, value)
  } catch {
    // The choice then stays for this page only.
  }
}

const savedEditor = (): EditorId => {
  const id = load(EDITOR_KEY)
  return isEditor(id) ? id : 'vscode'
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

interface Signature {
  /** `null`: the host has no references. `'failed'`: the request failed. */
  Args: { flagKey: string; references: References | null | 'failed' }
}

const EditorSettings: TOC<{ Args: { view: CodeReferences } }> = <template>
  <div class="bd-toolbar bd-ref-settings">
    <label class="bd-ref-setting">
      <span>Open in</span>
      <select class="bd-select" data-test-editor {{on "change" @view.pickEditor}}>
        {{#each @view.editors as |e|}}
          <option value={{e.id}} selected={{if (eq e.id @view.editor) true}}>{{e.name}}</option>
        {{/each}}
      </select>
    </label>
    <label class="bd-ref-setting bd-ref-root" data-test-root>
      <span>Local checkout root</span>
      <Input class="bd-mono" spellcheck="false" @value={{@view.localRoot}} @onValueChange={{@view.setRoot}} />
    </label>
  </div>
</template>

const FileLines: TOC<{ Args: { group: CodeReferences['files'][number]; editorName: string } }> = <template>
  <div class="bd-ref-file" data-test-ref-file={{@group.file}}>
    <div class="bd-ref-file-name bd-mono">{{@group.file}}</div>
    <ol class="bd-ref-lines">
      {{#each @group.refs as |ref|}}
        <li>
          <a
            class="bd-ref-line bd-mono"
            href={{ref.href}}
            title="Open {{ref.id}} in {{@editorName}}"
            aria-label="Open {{ref.id}} in {{@editorName}}"
            data-test-ref={{ref.id}}
          >{{ref.line}}</a>
          <code class="bd-ref-text" data-test-ref-text={{ref.id}}>{{ref.text}}</code>
        </li>
      {{/each}}
    </ol>
  </div>
</template>

const NoReferences: TOC<{ Args: { view: CodeReferences } }> = <template>
  <div class="bd-card bd-empty-state">
    <svg class="bd-empty-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m7 6-4 4 4 4m6-8 4 4-4 4" /></svg>
    {{#if @view.failed}}
      <p class="bd-empty" data-test-references-empty>Code references could not be loaded</p>
      <p class="bd-empty-hint">The API did not give the references. Reload the page to try again.</p>
    {{else if @view.data}}
      <p class="bd-empty" data-test-references-empty>No references found</p>
      <p class="bd-empty-hint">
        No code names this flag (scanned {{@view.scanned}}), so it may be safe to remove.
      </p>
    {{else}}
      <p class="bd-empty" data-test-references-empty>Code references are not configured</p>
      <p class="bd-empty-hint">
        Run <code>benchdog refs --json</code> at build time and give the output to the API's
        <code>references</code> option.
      </p>
    {{/if}}
  </div>
</template>

/** Where the code names the flag, with links that open each line in the viewer's editor. */
export default class CodeReferences extends Component<Signature> {
  editors = EDITORS
  @tracked editor = savedEditor()
  @tracked localRoot = load(ROOT_KEY) || (this.data?.root ?? '')

  get data(): References | null {
    return this.args.references === 'failed' ? null : this.args.references
  }

  get failed() {
    return this.args.references === 'failed'
  }

  get list(): Reference[] {
    return this.data?.references[this.args.flagKey] ?? []
  }

  get editorName() {
    return EDITORS.find(e => e.id === this.editor)!.name
  }

  get files() {
    const root = this.localRoot.trim() || (this.data?.root ?? '')
    const byFile = new Map<string, Reference[]>()
    for (const ref of this.list) byFile.set(ref.file, [...(byFile.get(ref.file) ?? []), ref])
    return [...byFile].map(([file, refs]) => ({
      file,
      refs: refs.map(ref => ({
        ...ref,
        id: `${file}:${ref.line}`,
        href: editorLink(this.editor, root, file, ref.line),
      })),
    }))
  }

  get count() {
    return `${plural(this.list.length, 'reference')} in ${plural(this.files.length, 'file')}`
  }

  get scanned() {
    return this.data?.generatedAt.slice(0, 10)
  }

  pickEditor = (event: Event) => {
    const id = (event.target as HTMLSelectElement).value
    if (!isEditor(id)) return
    this.editor = id
    save(EDITOR_KEY, id)
  }

  setRoot = (value: string) => {
    this.localRoot = value
    save(ROOT_KEY, value)
  }

  <template>
    <section class="bd-section" data-test-references>
      <div class="bd-section-header">
        <h2>Code references</h2>
        {{#if this.list.length}}
          <p class="bd-subtitle"><span data-test-ref-count>{{this.count}}</span> · scanned {{this.scanned}}</p>
        {{/if}}
      </div>

      {{#if this.list.length}}
        <EditorSettings @view={{this}} />
        <div class="bd-card">
          {{#each this.files as |group|}}
            <FileLines @group={{group}} @editorName={{this.editorName}} />
          {{/each}}
        </div>
      {{else}}
        <NoReferences @view={{this}} />
      {{/if}}
    </section>
  </template>
}
