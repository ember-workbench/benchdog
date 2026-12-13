import { APPROVAL, AUTOMATION_OK, RETREATS, nextPhase, transition } from '@benchdog-ts/migrate'
import type {
  Actor,
  Facts,
  MigrationAttest,
  Phase,
  Status,
  TransitionRequest,
} from '@benchdog-ts/migrate'
import type { Manifest } from '@benchdog-ts/migrate/compiler'

import { BackfillRunner } from './backfill.js'
import { CrossStore, RELAY_PHASES } from './cross-store.js'
import { num } from './db.js'
import { MigrateError, Refused } from './errors.js'
import { ledgerTime } from './ledger.js'
import type { CheckRow, EventRow, JobRow, MigrationRow } from './ledger.js'
import { crossStore, statementOf } from './manifest.js'
import type { Runtime } from './runtime.js'

/** The actor of each action that the runtime does with no person. */
export const AUTOMATION: Actor = Object.freeze({ kind: 'automation', id: 'benchdog-migrate' })

const TERMINAL: readonly Phase[] = ['closed', 'rolled_back']
const DRAIN_FACTOR = 5

/** The result of an action that the phase machine permits. */
export interface Moved {
  ok: true
  phase: Phase
  status: Status
}

export interface ActionOptions {
  actor: Actor
  reason?: string | null
}

export interface AdvanceOptions extends ActionOptions {
  /** The second person, for `cut_over` and `cleanup_merged`. */
  approval?: string | null
  attest?: MigrationAttest
}

/** Ruby and Python write a float with a decimal point. The reason of an event is the same text. */
const floatText = (value: number): string =>
  Number.isInteger(value) ? `${value}.0` : String(value)

/**
 * The phase control of one migration. It reads the facts, asks the phase machine, and writes
 * the result and its effects to the ledger.
 */
export class Control {
  readonly manifest: Manifest
  readonly #runtime: Runtime

  constructor(runtime: Runtime, manifest: Manifest) {
    this.#runtime = runtime
    this.manifest = manifest
  }

  get id(): string {
    return this.manifest.id
  }

  async row(): Promise<MigrationRow> {
    const row = await this.#ledger.find(this.id)
    if (!row) {
      throw new MigrateError(
        `The migration ${this.id} is not in the ledger. Run \`benchdog-migrate plan\`.`,
      )
    }
    return row
  }

  /** Adds the migration to the ledger. A plan can change only before the expand. */
  async register(actor: Actor): Promise<MigrationRow> {
    const found = await this.#ledger.find(this.id)
    if (!found) return this.#ledger.create(this.manifest, actor)
    if (found.plan_hash === this.manifest.planHash) return found
    if (found.phase !== 'planned') {
      throw new MigrateError(`The plan of ${this.id} changed after the migration started.`)
    }
    await this.#ledger.setPlanHash(this.id, this.manifest.planHash)
    return this.row()
  }

  /** Goes to the next phase. The gates must be open. */
  async advance(options: AdvanceOptions): Promise<Moved> {
    const { actor, approval, attest = {}, reason } = options
    let current = await this.row()
    const to = nextPhase(current.phase)
    if (to === 'verifying' && current.status === 'active' && actor.kind === 'person') {
      await new BackfillRunner(this.#runtime, this.manifest).finalize(actor.id)
      current = await this.row()
    }
    const request: TransitionRequest = {
      action: 'advance',
      ...(to === null ? {} : { to }),
      actor,
      facts: await this.facts(current, attest),
      ...(approval ? { approval: { by: approval } } : {}),
    }
    return this.#commit(current, request, reason)
  }

  /** Automation takes the next edge when the phase machine permits it. It gives null when not. */
  async autoAdvance(): Promise<Moved | null> {
    const current = await this.row()
    const to = nextPhase(current.phase)
    if (to === null || !AUTOMATION_OK.includes(to)) return null
    try {
      return await this.#commit(
        current,
        { action: 'advance', to, actor: AUTOMATION, facts: await this.facts(current) },
        null,
      )
    } catch (error) {
      if (error instanceof Refused) return null
      throw error
    }
  }

  async retreat(options: ActionOptions & { to: Phase }): Promise<Moved> {
    const request: TransitionRequest = { action: 'retreat', to: options.to, actor: options.actor }
    const current = await this.row()
    await this.#drain(current, request)
    return this.#commit(current, request, options.reason)
  }

  async rollback(options: ActionOptions): Promise<Moved> {
    return this.#commit(
      await this.row(),
      { action: 'rollback', actor: options.actor },
      options.reason,
    )
  }

  /** The actions that change only the status: pause, resume, fail and retry. */
  async change(
    action: 'pause' | 'resume' | 'fail' | 'retry',
    options: ActionOptions,
  ): Promise<Moved> {
    return this.#commit(await this.row(), { action, actor: options.actor }, options.reason)
  }

  /** Asks for the approval of the next phase. A second person approves it. */
  async request(options: ActionOptions): Promise<void> {
    const current = await this.row()
    const to = nextPhase(current.phase)
    if (options.actor.kind !== 'person') throw new Refused({ code: 'person_required' })
    if (TERMINAL.includes(current.phase)) throw new Refused({ code: 'terminal' })
    if (to === null || !APPROVAL.includes(to)) throw new Refused({ code: 'no_approval_needed' })
    if (current.status !== 'active') throw new Refused({ code: 'not_active' })
    await this.#ledger.note(this.id, 'request', current, to, options.actor, options.reason)
  }

  async withdraw(options: ActionOptions): Promise<void> {
    const current = await this.row()
    const pending = await this.pendingRequest(current)
    if (!pending) throw new Refused({ code: 'no_request' })
    await this.#ledger.note(
      this.id,
      'withdraw',
      current,
      pending.to_phase,
      options.actor,
      options.reason,
    )
  }

  /**
   * The second person approves the request: the migration goes to the next phase. The person
   * who asked is the actor of the event.
   */
  async approve(options: ActionOptions & { attest?: MigrationAttest }): Promise<Moved> {
    const current = await this.row()
    const pending = await this.pendingRequest(current)
    if (!pending) throw new Refused({ code: 'no_request' })
    const request: TransitionRequest = {
      action: 'advance',
      to: pending.to_phase,
      actor: { kind: 'person', id: pending.actor_id },
      approval: { by: options.actor.id },
      facts: await this.facts(current, options.attest ?? {}),
    }
    return this.#commit(current, request, options.reason ?? pending.reason)
  }

  /** The request for the next phase that has no answer, or null. */
  async pendingRequest(current?: MigrationRow): Promise<EventRow | null> {
    const row = current ?? (await this.row())
    let pending: EventRow | null = null
    for (const event of await this.#ledger.events(this.id)) {
      if (event.action === 'request') pending = event
      else if (event.action === 'withdraw') pending = null
      else if (event.from_phase !== event.to_phase) pending = null
    }
    return pending && pending.from_phase === row.phase ? pending : null
  }

  /**
   * The guard of the reads. Automation moves the reads back to the old side when the new side
   * is not safe: too many shadow mismatches, or harm from the Observe guard.
   */
  async guardReads(): Promise<Moved | null> {
    const current = await this.row()
    if (current.status !== 'active' || !(RETREATS[current.phase] ?? []).includes('verifying')) {
      return null
    }
    const why = await this.#unsafeReads(current)
    if (why === null) return null
    const request: TransitionRequest = { action: 'retreat', to: 'verifying', actor: AUTOMATION }
    try {
      await this.#drain(current, request)
      return await this.#commit(current, request, `read guard: ${why}`)
    } catch (error) {
      if (error instanceof Refused) return null
      throw error
    }
  }

  /** Sets the percent of the reads that use the new side, in the reads_ramping phase. */
  async ramp(percent: number, options: ActionOptions): Promise<number> {
    const current = await this.row()
    if (options.actor.kind !== 'person') throw new Refused({ code: 'person_required' })
    if (current.phase !== 'reads_ramping' || current.status !== 'active') {
      throw new Refused({ code: 'not_ramping' })
    }
    if (!Number.isInteger(percent) || percent < 0 || percent > 100) {
      throw new MigrateError('The percent must be a whole number from 0 to 100.')
    }
    await this.#ledger.ramp(this.id, percent, options.actor, options.reason)
    this.#runtime.expire(this.id)
    return percent
  }

  /**
   * The facts of the gates (SPEC phases). `attest` has the facts that the database does not
   * show: referenceCount, flagArchived and scaffoldingRemoved.
   */
  async facts(current?: MigrationRow, attest: MigrationAttest = {}): Promise<Facts> {
    const row = current ?? (await this.row())
    const { manifest } = this
    const ledger = this.#ledger
    const entered = ledgerTime(row.phase_entered_at)
    const job = await ledger.job(this.id, 'backfill')
    const done = job && job.status === 'succeeded' ? job.finished_at : null
    const reverse = (
      await ledger.latestChecks(this.id, 'full_diff', 'reverse', row.phase_entered_at)
    )[0]
    const cross = crossStore(manifest) ? new CrossStore(this.#runtime, manifest) : null
    // The writes that the relay did not send to Redis are differences of the two sides.
    const pending = cross ? await cross.outboxCount() : 0
    const hours = (ledger.now().getTime() - entered.getTime()) / 3_600_000
    return {
      ...(await this.#offlineFacts(done)),
      ...(await this.#writerFacts()),
      expandApplied: await this.#expandApplied(),
      jobs: await this.#jobCounts(),
      rowsRemaining: cross
        ? job?.status === 'succeeded'
          ? 0
          : null
        : await this.#rowsRemaining(row, job),
      shadow: await ledger.counter(this.id, 'shadow', 'forward', entered),
      readPercent: row.read_percent,
      reverseVerifyRunning: reverse !== undefined,
      soakHoursElapsed: row.phase === 'soaking' ? Math.floor(hours * 1000) / 1000 : 0,
      reverseMismatches: reverse ? reverse.mismatches + pending : null,
      referenceCount: attest.referenceCount ?? null,
      cleanupDeployed: this.#runtime.cleanupDeployed(manifest),
      dropApplied: await this.#dropApplied(),
      flagArchived: attest.flagArchived === true,
      scaffoldingRemoved: attest.scaffoldingRemoved === true,
    }
  }

  get #ledger(): Runtime['ledger'] {
    return this.#runtime.ledger
  }

  /** The expand step makes the target columns. For a new table, it makes the table. */
  async #expandApplied(): Promise<boolean> {
    const { manifest } = this
    const db = this.#runtime.db
    const table = manifest.target.table
    if (!(await db.tableExists(table))) return false
    for (const column of manifest.target.columns) {
      if (!(await db.columnExists(table, column))) return false
    }
    return !manifest.crossStore || (await db.tableExists(manifest.crossStore.outbox))
  }

  /**
   * The contract step removes the old columns. For a table rewrite, it removes the old
   * table. For a cross-store plan, it removes the outbox: the old side is not in SQL.
   */
  async #dropApplied(): Promise<boolean> {
    const { manifest } = this
    const db = this.#runtime.db
    if (manifest.crossStore) return !(await db.tableExists(manifest.crossStore.outbox))
    if (manifest.shape === 'table_rewrite') return !(await db.tableExists(manifest.source.table))
    for (const column of manifest.source.columns) {
      if (await db.columnExists(manifest.source.table, column)) return false
    }
    return true
  }

  /**
   * A retreat of a cross-store plan gives the authority back to Redis. The writes in the
   * outbox go to Redis first: a write must not stay only on the SQL side.
   */
  async #drain(current: MigrationRow, request: TransitionRequest): Promise<void> {
    if (!crossStore(this.manifest) || !RELAY_PHASES.includes(current.phase)) return
    const from = { phase: current.phase, status: current.status }
    if (!transition(from, request, this.manifest.policy).ok) return
    await new CrossStore(this.#runtime, this.manifest).relay()
  }

  async #commit(
    current: MigrationRow,
    request: TransitionRequest,
    reason: string | null | undefined,
  ): Promise<Moved> {
    const from = { phase: current.phase, status: current.status }
    const result = transition(from, request, this.manifest.policy)
    if (!result.ok) throw new Refused(result)
    await this.#runtime.db.transaction(async () => {
      const applied = await this.#ledger.apply(this.id, {
        action: request.action,
        from,
        to: { phase: result.phase, status: result.status },
        actor: request.actor,
        approvedBy: request.approval?.by ?? null,
        reason: reason ?? null,
        readPercent: readPercent(request, result),
      })
      if (!applied) throw new Refused({ code: 'conflict' })
      await this.#effects(request, result)
    })
    this.#runtime.expire(this.id)
    return result
  }

  async #effects(request: TransitionRequest, result: Moved): Promise<void> {
    const ledger = this.#ledger
    const moves = request.action === 'advance' || request.action === 'retreat'
    // The shadow counters are for one visit to one phase. A new visit starts from zero.
    if (moves && (result.phase === 'verifying' || result.phase === 'reads_ramping')) {
      await ledger.resetCounters(this.id, 'shadow')
    }
    if (moves && result.phase === 'backfilling') {
      await ledger.cancelJobs(this.id, 'backfill')
      await ledger.createJob(this.id, 'backfill', this.manifest.backfill.batch)
      await ledger.finalizedBy(this.id, null)
    } else if (request.action === 'rollback') {
      // The app uses only the old side now. The sync triggers must not write it.
      for (const sql of this.manifest.triggers?.drop ?? []) await this.#runtime.db.raw(sql)
    } else if (request.action === 'retry') {
      await ledger.retryJobs(this.id)
    }
  }

  async #unsafeReads(current: MigrationRow): Promise<string | null> {
    const { policy } = this.manifest
    if ((await this.#runtime.signals(this.manifest)).observeGuard === 'harm') return 'observe_guard'
    if (current.phase !== 'reads_ramping' || !policy.shadowReads) return null
    const shadow = await this.#ledger.counter(
      this.id,
      'shadow',
      'forward',
      ledgerTime(current.phase_entered_at),
    )
    if (shadow.compared < policy.minSamples || shadow.compared === 0) return null
    const rate = shadow.mismatches / shadow.compared
    if (rate <= policy.shadowRate) return null
    return `shadow mismatch rate ${floatText(Number(rate.toFixed(5)))}`
  }

  async #writerFacts(): Promise<Pick<Facts, 'writers' | 'oldBuildsDrained'>> {
    const now = this.#ledger.now().getTime()
    const ttl = this.#runtime.config.writerTtl * 1000
    const live = await this.#ledger.writers(this.id, new Date(now - ttl))
    const recent = await this.#ledger.writers(this.id, new Date(now - ttl * DRAIN_FACTOR))
    return {
      writers: {
        registered: live.length,
        ready: live.filter(writer => writer.dual_write_ready).length,
      },
      oldBuildsDrained: recent.every(writer => writer.dual_write_ready),
    }
  }

  async #jobCounts(): Promise<{ total: number; succeeded: number }> {
    const jobs = (await this.#ledger.jobs(this.id, 'backfill')).filter(
      job => job.status !== 'cancelled',
    )
    return { total: jobs.length, succeeded: jobs.filter(job => job.status === 'succeeded').length }
  }

  /** After the finalize pass, each row that comes is a dual write: no rows remain. */
  async #rowsRemaining(current: MigrationRow, job: JobRow | undefined): Promise<number | null> {
    if (!job) return null
    if (job.status === 'succeeded' && current.finalized_by) return 0
    const db = this.#runtime.db
    const lo: unknown = job.cursor === null ? null : JSON.parse(job.cursor)
    const statement = statementOf(this.manifest, lo === null ? 'total' : 'remaining')
    return num((await db.run(statement, { lo })).rows[0]?.n)
  }

  /** The checks count only when they ran after the end of the backfill. */
  async #offlineFacts(
    done: string | null,
  ): Promise<Pick<Facts, 'invariantsPassed' | 'offlineMismatches' | 'fullDiffPassed'>> {
    if (done === null) {
      return { invariantsPassed: false, offlineMismatches: null, fullDiffPassed: false }
    }
    const { policy, invariants } = this.manifest
    const checks = await this.#ledger.latestChecks(this.id, 'invariant', 'forward', done)
    const diff = (await this.#ledger.latestChecks(this.id, 'full_diff', 'forward', done))[0]
    const sum = checks.reduce((total: number, check: CheckRow) => total + check.mismatches, 0)
    return {
      invariantsPassed: invariants.every(invariant =>
        checks.some(check => check.name === invariant.name && check.mismatches === 0),
      ),
      offlineMismatches: policy.fullDiff ? (diff ? diff.mismatches + sum : null) : sum,
      fullDiffPassed: diff !== undefined && diff.mismatches <= policy.offlineBudget,
    }
  }
}

function readPercent(request: TransitionRequest, result: Moved): number | null {
  if (result.phase === 'cut_over' && request.action === 'advance') return 100
  const moves = request.action === 'advance' || request.action === 'retreat'
  if (moves && (result.phase === 'verifying' || result.phase === 'reads_ramping')) return 0
  return null
}
