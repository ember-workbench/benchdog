import { tracked } from '@glimmer/tracking'

/** The width of a phone, as the `@media (max-width: 48rem)` blocks of `app.css`. */
const PHONE = '(max-width: 48rem)'

/** Tells if the window is as narrow as a phone. It changes with the window. */
class PhoneWidth {
  #query = globalThis.matchMedia?.(PHONE)
  @tracked matches = this.#query?.matches === true

  constructor() {
    this.#query?.addEventListener('change', e => (this.matches = e.matches))
  }
}

export const phoneWidth = new PhoneWidth()
