import type { TOC } from '@ember/component/template-only'

/** A key of the footer: the keys to press, and what they do. */
export interface KeyHint {
  keys: readonly string[]
  does: string
}

/** The keys of each list page with an inspector (FR-3 of the console workspace PRD). */
export const LIST_KEYS: readonly KeyHint[] = [
  { keys: ['J', 'K'], does: 'move' },
  { keys: ['↵'], does: 'open' },
  { keys: ['Esc'], does: 'close inspector' },
]

/**
 * The footer with the keys of a page (FR-10 of the console workspace PRD). It stays at the bottom
 * of the list. Give only the keys that work on the page.
 *
 *   <KeyHints @keys={{LIST_KEYS}} />
 */
const KeyHints: TOC<{ Element: HTMLElement; Args: { keys: readonly KeyHint[] } }> = <template>
  <div class="bd-key-hints" data-test-key-hints ...attributes>
    {{#each @keys as |hint index|}}
      {{#if index}}<span aria-hidden="true"> · </span>{{/if}}
      <span class="bd-key-hint">{{#each hint.keys as |key|}}<kbd class="bd-kbd">{{key}}</kbd> {{/each}}{{hint.does}}</span>
    {{/each}}
  </div>
</template>

export default KeyHints
