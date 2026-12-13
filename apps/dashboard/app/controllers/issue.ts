import { tracked } from '@glimmer/tracking'

import SelectionController from '../selection.ts'
import type { IssueEventDetail } from '../services/api.ts'

/** The id of an event in the URL: the digits of its time. */
export const eventId = (e: IssueEventDetail) => e.timestamp.replace(/\D/g, '')

/**
 * The issue page: `sel` is the event in the inspector, and `tab` its tab (console WI-11). With no `sel`, the inspector shows the
 * newest event, as the top of the page did before, until the user closes it.
 */
export default class IssueController extends SelectionController {
  declare model: { events: IssueEventDetail[] }
  queryParams = ['sel', 'tab']
  @tracked tab = 'stack'
  @tracked closed = false

  setTab = (tab: string) => {
    this.tab = tab
  }

  get selected() {
    if (this.sel || this.closed) return this.sel
    const newest = this.model.events[0]
    return newest ? eventId(newest) : ''
  }

  select = (id: string) => {
    this.closed = false
    this.sel = id
  }

  close = () => {
    this.closed = true
    this.sel = ''
  }
}
