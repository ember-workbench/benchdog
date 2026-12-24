import type { Change } from './store.js'

/** The state of an approval request. */
export type ApprovalState = 'pending' | 'approved' | 'rejected' | 'applied' | 'expired'

/** A change in a protected environment that waits for a second person (four eyes). */
export interface Approval {
  id: string
  environment: string
  state: ApprovalState
  requestedBy: string
  requestedAt: string
  /** The reason of the person who asked. */
  reason: string
  decidedBy: string | null
  decisionReason?: string
  /** When a person approved or rejected the request. `null` or absent before the decision. */
  decidedAt?: string | null
  change: Change
}

/** Where approval requests are kept. */
export interface ApprovalStore {
  create(approval: Approval): Promise<void>
  get(environment: string, id: string): Promise<Approval | undefined>
  /** The requests of an environment, oldest first. */
  list(environment: string, state?: ApprovalState): Promise<Approval[]>
  /**
   * Moves a request from `pending` to another state, in one step. Gives `undefined` when the
   * request is not pending, so two people cannot decide the same request.
   */
  decide(
    environment: string,
    id: string,
    next: Pick<Approval, 'state' | 'decidedBy' | 'decisionReason' | 'decidedAt'>,
  ): Promise<Approval | undefined>
  /** Sets the state after a decision (for example `approved` to `applied`). */
  setState(environment: string, id: string, state: ApprovalState): Promise<void>
}

/** Approval requests in memory. */
export class MemoryApprovalStore implements ApprovalStore {
  readonly #items = new Map<string, Approval>()
  readonly #key = (environment: string, id: string) => `${environment}\u0000${id}`

  async create(approval: Approval) {
    this.#items.set(this.#key(approval.environment, approval.id), structuredClone(approval))
  }

  async get(environment: string, id: string) {
    const item = this.#items.get(this.#key(environment, id))
    return item && structuredClone(item)
  }

  async list(environment: string, state?: ApprovalState) {
    return [...this.#items.values()]
      .filter(a => a.environment === environment && (!state || a.state === state))
      .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt))
      .map(a => structuredClone(a))
  }

  async decide(
    environment: string,
    id: string,
    next: Pick<Approval, 'state' | 'decidedBy' | 'decisionReason' | 'decidedAt'>,
  ) {
    const item = this.#items.get(this.#key(environment, id))
    if (!item || item.state !== 'pending') return undefined
    Object.assign(item, next)
    return structuredClone(item)
  }

  async setState(environment: string, id: string, state: ApprovalState) {
    const item = this.#items.get(this.#key(environment, id))
    if (item) item.state = state
  }
}
