import { ComponentHarness, Harness, label, role, testId } from '@harnessed-ts/core'
import type { EnvConfig } from '@harnessed-ts/core'
import { ember } from '@harnessed-ts/ember'

const squash = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim()

/** The text of an element, with a space between its cells (`td`, `th`, `dt`, `dd`). */
const textOf = (element: Element | null | undefined) => {
  if (!element) return ''
  const cells = element.querySelectorAll('td, th, dt, dd')
  return cells.length
    ? squash([...cells].map(c => c.textContent).join(' '))
    : squash(element.textContent)
}

/**
 * The TRUST pages as their boards show them (WI-14 of the console workspace PRD): the table rows,
 * the summary cards and the forms in the inspector. Each reading looks in the document, so the
 * harness works in an app test and in a Jig story. Its host is the element with
 * `data-test-workspace`, as for `WorkspaceHarness`.
 *
 *   const trust = new TrustHarness()
 *   await trust.rows('entry').should.eql(['ana.ruiz flag.update new-checkout Step to 50%.'])
 */
export class TrustHarness extends ComponentHarness {
  constructor(env: EnvConfig = ember()) {
    super(env)
  }

  /** The text of each element with `data-test-<id>`, with the white space squashed. */
  async rows(id: string): Promise<string[]> {
    return [...document.querySelectorAll<HTMLElement>(`[data-test-${id}]`)].map(textOf)
  }

  /** The text of the first element with `data-test-<id>`, or `''`. */
  async textOf(id: string): Promise<string> {
    return textOf(document.querySelector<HTMLElement>(`[data-test-${id}]`))
  }

  /** The label of each radio of the form field `path`, in brackets when it is checked. */
  async radios(path: string): Promise<string[]> {
    const radios = document.querySelectorAll<HTMLInputElement>(
      `[data-test-fw-field="${path}"] input[type="radio"]`,
    )
    return [...radios].map(radio => {
      const text = squash(document.querySelector(`label[for="${radio.id}"]`)?.textContent)
      return radio.checked ? `[${text}]` : text
    })
  }

  /** Checks the radio with the accessible name `name`. */
  async choose(name: string | RegExp): Promise<void> {
    await this.elementBy(role('radio', { name })).click()
  }

  /** Clicks the button or link `name`. */
  async click(name: string): Promise<void> {
    const button = this.elementBy(role('button', { name }))
    if (await button.count()) await button.click()
    else await this.elementBy(role('link', { name })).click()
  }

  /** Types `value` in the field with the label `name`. */
  async fill(name: string, value: string): Promise<void> {
    await this.elementBy(label(name)).fill(value)
  }

  /** Picks `value` in the select with the label `name`. */
  async select(name: string, value: string): Promise<void> {
    await this.elementBy(label(name)).selectOption(value)
  }

  /** `true` when the button `name` is there and can be clicked. */
  async canClick(name: string): Promise<boolean> {
    const button = this.elementBy(role('button', { name }))
    return (await button.count()) > 0 && (await button.isEnabled())
  }
}
Harness({ host: testId('workspace') })(TrustHarness, undefined as never)
