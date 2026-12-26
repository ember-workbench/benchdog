// What the browser paints: the computed colours and the boxes that the design rules name. A check
// of the markup does not see a colour or a gap.

/** The one visible element for `selector`, with the text `text` when it is given. */
export function shown(selector: string, text?: string, root: ParentNode = document): HTMLElement {
  const found = [...root.querySelectorAll<HTMLElement>(selector)].filter(
    e =>
      e.getClientRects().length > 0 && (text === undefined || (e.textContent ?? '').includes(text)),
  )
  if (!found.length) throw new Error(`Nothing shows for ${selector} ${text ?? ''}`)
  return found[0]!
}

/** The computed colour of a CSS value, such as `var(--destructive)`, at `at`. */
export function colorOf(value: string, at: Element = document.body): string {
  const probe = at.ownerDocument.createElement('span')
  probe.style.color = value
  at.append(probe)
  const color = getComputedStyle(probe).color
  probe.remove()
  return color
}

export const textColor = (element: Element) => getComputedStyle(element).color
export const fill = (element: Element) => getComputedStyle(element).backgroundColor

/** The box of the text in an element, not of the element itself. */
export function textBox(element: Element): DOMRect {
  const range = element.ownerDocument.createRange()
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  let first: Node | null = null
  let last: Node | null = null
  while (walker.nextNode()) {
    if (!walker.currentNode.textContent?.trim()) continue
    first ??= walker.currentNode
    last = walker.currentNode
  }
  if (!first || !last) throw new Error('The element has no text')
  const text = first.textContent ?? ''
  range.setStart(first, text.length - text.trimStart().length)
  range.setEnd(last, (last.textContent ?? '').trimEnd().length)
  return range.getBoundingClientRect()
}
