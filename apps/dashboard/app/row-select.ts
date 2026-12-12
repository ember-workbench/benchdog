import { modifier } from 'ember-modifier'

/** A control in a row: a click on it does its own work, not a selection. */
const OWN_CLICK = 'a, button, input, textarea, select, label'

/**
 * A click on a table row selects it (the console workspace PRD, FR-1). A click on a link, a
 * button or a field in the row does not. The row keeps a link or a button for the keyboard.
 *
 *   <t.Row {{selectRow row.key @onSelect}}>
 */
export const selectRow = modifier(
  (row: HTMLElement, [id, onSelect]: [string, ((id: string) => void) | undefined]) => {
    if (!onSelect) return
    const click = (event: MouseEvent) => {
      if (!(event.target as HTMLElement).closest(OWN_CLICK)) onSelect(id)
    }
    row.addEventListener('click', click)
    return () => row.removeEventListener('click', click)
  },
)
