import { service } from '@ember/service'
import { tracked } from '@glimmer/tracking'
import type RouterService from '@ember/routing/router-service'

import type { AuditEntry } from '@benchdog-ts/core'

import SelectionController from '../selection.ts'
import type { Issue } from '../services/api.ts'
import { suspectChanges } from '../suspect-changes.ts'

/** The states of an issue, as the chips of the Issues page (FR-12 of the console workspace PRD). */
const STATES = [
  { id: 'open', label: 'Open' },
  { id: 'regressed', label: 'Regressed' },
  { id: 'resolved', label: 'Resolved' },
  { id: 'ignored', label: 'Ignored' },
]

/**
 * The Issues page. The query parameters keep the text query (`q`), the state chip (`state`), the
 * selected issue (`sel`) and the tab of the inspector (`tab`). The page filters the issues of the
 * route in the browser: a chip or a query sends no request.
 */
export default class IssuesController extends SelectionController {
  @service declare router: RouterService
  declare model: { issues: Issue[]; entries: AuditEntry[] | null }

  queryParams = ['q', 'state', 'sel', 'tab']
  @tracked q = ''
  @tracked state = ''
  @tracked tab = 'overview'

  /** The chips, each with the count of the issues in its state. */
  get chips() {
    return STATES.map(s => ({
      ...s,
      count: this.model.issues.filter(issue => issue.state === s.id).length,
    }))
  }

  /** The issues in the chip, with the text query in the type, the message or a release. */
  get issues() {
    const q = this.q.trim().toLowerCase()
    return this.model.issues.filter(
      issue =>
        (!this.state || issue.state === this.state) &&
        (!q ||
          `${issue.type} ${issue.message}`.toLowerCase().includes(q) ||
          issue.releases.some(r => r.release.toLowerCase().includes(q))),
    )
  }

  /**
   * The suspect changes of each issue, by fingerprint (FR-7): the list and the inspector read them.
   * `null` when the audit log could not be read.
   */
  get suspects(): Record<string, AuditEntry[]> | null {
    const { entries } = this.model
    if (!entries) return null
    return Object.fromEntries(
      this.model.issues.map(i => [i.fingerprint, suspectChanges(i, entries)]),
    )
  }

  setQuery = (q: string) => {
    this.q = q
  }

  setState = (state: string) => {
    this.state = state
  }

  setTab = (tab: string) => {
    this.tab = tab
  }

  /** Opens the issue page of the selected issue. */
  open = () => {
    if (this.sel) void this.router.transitionTo('issue', this.sel)
  }
}
