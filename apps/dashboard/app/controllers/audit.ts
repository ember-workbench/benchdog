import { tracked } from '@glimmer/tracking'
import type { AuditEntry, ChainResult } from '@benchdog-ts/core'

import SelectionController from '../selection.ts'
import { auditCsv, auditKind, download } from '../trust.ts'

/** The kinds of the audit actions, as the chips of the audit log (A-T4). */
const KINDS = [
  { id: 'flag', label: 'Flags' },
  { id: 'segment', label: 'Segments' },
  { id: 'approval', label: 'Approvals' },
  { id: 'schedule', label: 'Schedules' },
]

/**
 * The audit log. The query parameters keep the selected entry (`sel`, its sequence number), the
 * text query (`q`) and the kind chip (`kind`). The page filters the entries in the browser.
 */
export default class AuditController extends SelectionController {
  declare model: { entries: AuditEntry[]; verification: ChainResult }

  queryParams = ['sel', 'q', 'kind']
  @tracked q = ''
  @tracked kind = ''

  /** A chip for each kind that has entries, with its count. */
  get chips() {
    return KINDS.map(k => ({
      ...k,
      count: this.model.entries.filter(e => auditKind(e.action) === k.id).length,
    })).filter(k => k.count)
  }

  /** The entries of the chip, with the text query in the actor, the action, the object or the reason. */
  get entries() {
    const q = this.q.trim().toLowerCase()
    return this.model.entries.filter(
      e =>
        (!this.kind || auditKind(e.action) === this.kind) &&
        (!q ||
          [e.actor.name, e.actor.id, e.action, e.flag, e.segment, e.reason]
            .join(' ')
            .toLowerCase()
            .includes(q)),
    )
  }

  setQuery = (q: string) => {
    this.q = q
  }

  setKind = (kind: string) => {
    this.kind = kind
  }

  /** Downloads the entries in view as CSV. */
  exportCsv = () => download('audit-log.csv', auditCsv(this.entries))
}
