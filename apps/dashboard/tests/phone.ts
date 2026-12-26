import { shown } from './looks.ts'

/** The size of the phone in the design rules, in CSS px. */
export const PHONE = { width: 390, height: 844 }

/**
 * The dashboard in a window of a phone: the built page, in an `<iframe>` of 390 x 844, with the
 * live demo as its API. A media query, `scrollWidth` and `matchMedia` then give the answers of a
 * phone. The test window itself cannot change its size.
 */
export class Phone {
  readonly frame: HTMLIFrameElement
  #url = ''

  private constructor() {
    this.frame = document.createElement('iframe')
    this.frame.title = 'The dashboard on a phone'
    Object.assign(this.frame.style, {
      position: 'fixed',
      inset: '0 auto auto 0',
      zIndex: '9999',
      width: `${PHONE.width}px`,
      height: `${PHONE.height}px`,
      border: '0',
      background: '#fff',
    })
  }

  static async open(path: string, scheme: 'light' | 'dark' = 'light'): Promise<Phone> {
    const phone = new Phone()
    const base = new URL('../', location.href).href
    const html = await (await fetch(`${base}index.html`)).text()
    const page = html
      .replace('<head>', `<head><base href="${base}">`)
      .replace(/(<meta name="benchdog-api" content=)"[^"]*"/, '$1"demo:memory"')
    phone.#url = URL.createObjectURL(new Blob([page], { type: 'text/html' }))
    phone.frame.src = `${phone.#url}#${path}`
    document.body.append(phone.frame)
    await phone.until(() => phone.find('h1'))
    phone.document.documentElement.classList.toggle('dark', scheme === 'dark')
    phone.useFinger()
    // The scroll bar of a phone is over the page. The one of a desktop takes 15 px of its width.
    const style = phone.document.createElement('style')
    style.textContent = '* { scrollbar-width: none !important }'
    phone.document.head.append(style)
    return phone
  }

  get document(): Document {
    return this.frame.contentDocument!
  }

  /** Goes to another page of the dashboard, and waits for its title. */
  async visit(path: string, title: string) {
    const old = this.find('h1')
    const hash = `#${path}`
    if (this.window.location.hash === hash) return
    this.window.location.hash = hash
    await this.until(() => {
      const heading = this.find('h1')
      return heading !== old && heading?.textContent?.trim() === title
    })
  }

  /**
   * A test browser has a mouse. This makes the `(pointer: coarse)` rules of the style sheets apply,
   * as they do on a phone.
   */
  useFinger() {
    for (const sheet of this.document.styleSheets)
      for (const rule of sheet.cssRules)
        if (rule instanceof this.window.CSSMediaRule && rule.conditionText === '(pointer: coarse)')
          rule.media.mediaText = 'all'
  }

  private get window() {
    return this.frame.contentWindow as Window & typeof globalThis
  }

  find(selector: string): HTMLElement | null {
    return this.document?.querySelector<HTMLElement>(selector) ?? null
  }

  shown(selector: string, text?: string): HTMLElement {
    return shown(selector, text, this.document)
  }

  /** The elements for `selector` that show, with their boxes. */
  boxes(selector: string): { name: string; box: DOMRect }[] {
    return [...this.document.querySelectorAll<HTMLElement>(selector)]
      .filter(e => {
        const { clipPath, visibility } = this.window.getComputedStyle(e)
        return e.checkVisibility() && clipPath === 'none' && visibility !== 'hidden'
      })
      .map(e => ({
        name: (e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40),
        box: hitBox(e, this.window),
      }))
  }

  /**
   * The problems of the rules for a phone: a page that is too wide, a cut or a small control. A link
   * in a sentence has the height of its line (WCAG 2.5.8 has the same exception).
   */
  problems(): string[] {
    const found: string[] = []
    const width = this.document.documentElement.scrollWidth
    if (width > PHONE.width) found.push(`the page is ${width} px wide`)
    // The shell cuts what is too wide, so the width of the page does not tell it.
    for (const { name, box } of this.boxes('[data-test-workspace] > *'))
      if (box.right > PHONE.width + 0.5) found.push(`"${name}" goes to ${Math.round(box.right)} px`)
    for (const { name, box } of this.boxes(
      'main :is(a:not(p a), button, input, select, summary), .bd-menu-button',
    )) {
      if (box.left < -0.5 || box.right > PHONE.width + 0.5)
        found.push(`"${name}" is cut: ${Math.round(box.left)} to ${Math.round(box.right)}`)
      if (Math.round(box.height) < 44) found.push(`"${name}" is ${Math.round(box.height)} px high`)
    }
    return found
  }

  async until(ready: () => unknown, ms = 60_000): Promise<void> {
    const end = Date.now() + ms
    while (!ready()) {
      if (Date.now() > end) throw new Error('The phone did not get to the page')
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    // The next frame: the style and the layout of the new page.
    await new Promise(resolve => setTimeout(resolve, 100))
  }

  close() {
    this.frame.remove()
    URL.revokeObjectURL(this.#url)
  }
}

/** The box that a finger can hit: an `::after` that covers the row of a link is a part of it. */
function hitBox(element: HTMLElement, window: Window & typeof globalThis): DOMRect {
  // A label sends the click to its check box or its radio button.
  const label =
    element.matches('[type="checkbox"], [type="radio"], [role="checkbox"]') &&
    ((element as HTMLInputElement).labels?.[0] ?? element.closest('label'))
  const box = (label || element).getBoundingClientRect()
  const cover = window.getComputedStyle(element, '::after')
  if (cover.position !== 'absolute' || cover.content === 'none') return box
  return element.closest('li, tr')?.getBoundingClientRect() ?? box
}
