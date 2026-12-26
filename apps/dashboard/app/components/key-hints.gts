import type { TOC } from '@ember/component/template-only'

/** A key of the footer: the keys to press, and what they do. */
export interface KeyHint {
  keys: readonly string[]
  does: string
}

/** The keys of each list page with an inspector (FR-3 of the console workspace PRD). */
export const LIST_KEYS: readonly KeyHint[] = [
  { keys: ['J', 'K'], does: 'move' },
  { keys: ['Enter'], does: 'opens' },
  { keys: ['Esc'], does: 'closes' },
]

const sentence = (keys: readonly KeyHint[]) =>
  keys.map(hint => `${hint.keys.join(' and ')} ${hint.does}`).join(', ')

/**
 * The footer with the keys of a page (FR-10 of the console workspace PRD), as a sentence: "J and K
 * move, Enter opens, Esc closes". It stays at the bottom of the list. Give only the keys that work on
 * the page. It does not show for a coarse pointer (`app.css`).
 *
 *   <KeyHints @keys={{LIST_KEYS}} />
 */
const KeyHints: TOC<{ Element: HTMLElement; Args: { keys: readonly KeyHint[] } }> = <template>
  <div class="bd-key-hints" data-test-key-hints ...attributes>
    {{sentence @keys}}
  </div>
</template>

export default KeyHints
