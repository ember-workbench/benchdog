import { ALL_CAPABILITIES, nextAuditEntry } from '@benchdog-ts/core'
import type { AuditEntry, AuditInput, Change, FlagSet, FlagStore } from '@benchdog-ts/core'

interface FlagRow {
  environment: string
  key: string
  data: string
}

interface SegmentRow {
  environment: string
  name: string
  data: string
}

interface AuditRow {
  environment: string
  seq: number
  hash: string
  at: Date
  flag: string | null
  data: string
}

/** The parts of a generated Prisma client that the store uses. */
export interface BenchdogPrismaModels {
  benchdogFlag: {
    findMany(args: { where: { environment: string } }): Promise<FlagRow[]>
    upsert(args: {
      where: { environment_key: { environment: string; key: string } }
      create: FlagRow
      update: { data: string }
    }): Promise<unknown>
    delete(args: {
      where: { environment_key: { environment: string; key: string } }
    }): Promise<unknown>
  }
  benchdogSegment: {
    findMany(args: { where: { environment: string } }): Promise<SegmentRow[]>
    upsert(args: {
      where: { environment_name: { environment: string; name: string } }
      create: SegmentRow
      update: { data: string }
    }): Promise<unknown>
    delete(args: {
      where: { environment_name: { environment: string; name: string } }
    }): Promise<unknown>
  }
  benchdogAuditEntry: {
    findFirst(args: {
      where: { environment: string }
      orderBy: { seq: 'desc' }
    }): Promise<AuditRow | null>
    findMany(args: { where: { environment: string }; orderBy: { seq: 'asc' } }): Promise<AuditRow[]>
    create(args: { data: AuditRow }): Promise<unknown>
  }
}

/** A generated Prisma client with the Benchdog models (`prisma/benchdog.prisma`). */
export interface BenchdogPrismaClient extends BenchdogPrismaModels {
  $transaction<R>(fn: (tx: BenchdogPrismaModels) => Promise<R>): Promise<R>
}

/** Options for {@link PrismaStore}. */
export interface PrismaStoreOptions {
  clock?: () => number
  /** How many times to try a write again after a conflict with another writer. */
  maxRetries?: number
}

// P2002: unique key (two writers took the same seq). P2034: write conflict or deadlock.
const RETRY_CODES = new Set(['P2002', 'P2034'])
const CONFLICT_MESSAGE = /deadlock|database is locked|could not serialize|SQLITE_BUSY/i
const hasConflictCode = (e: object): boolean =>
  'code' in e && typeof e.code === 'string' && RETRY_CODES.has(e.code)
const hasConflictMessage = (e: object): boolean =>
  'message' in e && typeof e.message === 'string' && CONFLICT_MESSAGE.test(e.message)
const isConflict = (e: unknown): boolean =>
  !!e && typeof e === 'object' && (hasConflictCode(e) || hasConflictMessage(e))

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function readSet(db: BenchdogPrismaModels, environment: string): Promise<FlagSet> {
  const [flags, segments] = await Promise.all([
    db.benchdogFlag.findMany({ where: { environment } }),
    db.benchdogSegment.findMany({ where: { environment } }),
  ])
  return {
    environment,
    flags: Object.fromEntries(flags.map(row => [row.key, JSON.parse(row.data)])),
    segments: Object.fromEntries(segments.map(row => [row.name, JSON.parse(row.data)])),
  }
}

/** The arguments of one write. */
interface WriteRequest {
  environment: string
  change: Change
  audit: AuditInput
}

/** Applies the change to the flag or segment tables. */
async function applyChange(
  tx: BenchdogPrismaModels,
  { environment, change }: WriteRequest,
): Promise<void> {
  switch (change.kind) {
    case 'putFlag':
      await tx.benchdogFlag.upsert({
        where: { environment_key: { environment, key: change.flag.key } },
        create: { environment, key: change.flag.key, data: JSON.stringify(change.flag) },
        update: { data: JSON.stringify(change.flag) },
      })
      break
    case 'deleteFlag':
      await tx.benchdogFlag.delete({
        where: { environment_key: { environment, key: change.key } },
      })
      break
    case 'putSegment':
      await tx.benchdogSegment.upsert({
        where: { environment_name: { environment, name: change.name } },
        create: { environment, name: change.name, data: JSON.stringify(change.expression) },
        update: { data: JSON.stringify(change.expression) },
      })
      break
    case 'deleteSegment':
      await tx.benchdogSegment.delete({
        where: { environment_name: { environment, name: change.name } },
      })
      break
  }
}

/**
 * A Benchdog flag store on Prisma. Each write is one transaction: it reads the last audit
 * entry, applies the change and appends the next entry. The primary key `(environment, seq)`
 * stops two writers from taking the same seq; the loser tries again.
 */
export class PrismaStore implements FlagStore {
  readonly capabilities = ALL_CAPABILITIES
  readonly #prisma: BenchdogPrismaClient
  readonly #clock: () => number
  readonly #maxRetries: number

  constructor(prisma: BenchdogPrismaClient, options: PrismaStoreOptions = {}) {
    this.#prisma = prisma
    this.#clock = options.clock ?? Date.now
    this.#maxRetries = options.maxRetries ?? 20
  }

  load(environment: string): Promise<FlagSet> {
    return readSet(this.#prisma, environment)
  }

  async version(environment: string): Promise<string> {
    const last = await this.#prisma.benchdogAuditEntry.findFirst({
      where: { environment },
      orderBy: { seq: 'desc' },
    })
    return String(last?.seq ?? 0)
  }

  async write(environment: string, change: Change, audit: AuditInput): Promise<AuditEntry> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#prisma.$transaction(tx =>
          this.#writeIn(tx, { environment, change, audit }),
        )
      } catch (e) {
        if (attempt >= this.#maxRetries || !isConflict(e)) throw e
        await pause(Math.random() * 10 * (attempt + 1))
      }
    }
  }

  async #writeIn(tx: BenchdogPrismaModels, request: WriteRequest): Promise<AuditEntry> {
    const { environment, change, audit } = request
    const lastRow = await tx.benchdogAuditEntry.findFirst({
      where: { environment },
      orderBy: { seq: 'desc' },
    })
    const set = await readSet(tx, environment)
    const last = lastRow ? (JSON.parse(lastRow.data) as AuditEntry) : undefined
    const entry = await nextAuditEntry(environment, last, set, change, audit, this.#clock())
    // The entry goes in first: if another writer took this seq, the write stops here.
    await tx.benchdogAuditEntry.create({
      data: {
        environment,
        seq: entry.seq,
        hash: entry.hash,
        at: new Date(entry.at),
        flag: entry.flag ?? null,
        data: JSON.stringify(entry),
      },
    })
    await applyChange(tx, request)
    return entry
  }

  async auditLog(environment: string): Promise<AuditEntry[]> {
    const rows = await this.#prisma.benchdogAuditEntry.findMany({
      where: { environment },
      orderBy: { seq: 'asc' },
    })
    return rows.map(row => JSON.parse(row.data) as AuditEntry)
  }
}
