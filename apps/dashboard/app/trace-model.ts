// The model of a distributed trace for the trace views (FR-1 to FR-7 of the code links PRD): the
// span tree, the depths, the self times, the exec time of each service, the critical path, the
// hops and the span groups. Pure: no Ember.
import type { SpanRecord } from '@benchdog-ts/core'

/** The number of service colours (`--bd-svc-0` to `--bd-svc-7`). */
export const SERVICE_COLORS = 8

/** The colour of a service: a hash of its name into 8 tokens, so it is the same on each page. */
export function serviceColor(service: string): string {
  // FNV-1a, 32 bit.
  let hash = 0x811c9dc5
  for (let i = 0; i < service.length; i++) {
    hash ^= service.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `var(--bd-svc-${hash % SERVICE_COLORS})`
}

/**
 * A duration in ms as text: `0.4 ms`, `725 ms`, `1.05 s`, `61 s`. Each page shows a duration with
 * it, so the unit changes to seconds at 1,000 ms on each page.
 */
export function durationText(ms: number): string {
  if (ms < 1) return `${Number(ms.toFixed(1))} ms`
  if (Math.round(ms) < 1000) return `${Math.round(ms)} ms`
  if (ms < 10_000) return `${Number((ms / 1000).toFixed(2))} s`
  return `${Math.round(ms / 1000)} s`
}

/** A duration in nanoseconds (as the spans have it) as text. */
export const nsText = (ns: unknown): string => durationText(Number(ns) / 1e6)

/** One span in the tree. Times are in ms after the start of the trace. */
export interface TraceNode {
  span: SpanRecord
  id: string
  name: string
  /** The service: `service.name`, or the host of an external call with no SDK (`api.stripe.com`). */
  service: string
  depth: number
  parent: TraceNode | null
  children: TraceNode[]
  /** The start as drawn: never before the start of the parent. */
  startMs: number
  durationMs: number
  endMs: number
  /** The time that no child covers. */
  selfMs: number
  /** The number of spans under this span. */
  descendants: number
  error: boolean
  /** The service of the parent, when it is another service (a hop), else `''`. */
  hopFrom: string
  /** The parent id is set, but the parent is not in the trace. */
  missingParent: boolean
  /** How much the span starts before its parent (clock skew), in ms. 0 when it does not. */
  skewMs: number
}

/** The exec time of one service: the sum of the self times of its spans. */
export interface ServiceTime {
  service: string
  execMs: number
  /** The whole percent of the exec time of the trace. */
  percent: number
  color: string
}

/** One row of the span list: the spans of one service and name (FR-4). */
export interface SpanGroup {
  service: string
  name: string
  count: number
  meanMs: number
  execMs: number
  percent: number
  errors: number
  /** The slowest span of the group: a click on the row selects it. */
  slowest: TraceNode
}

const startOf = (span: SpanRecord) => Date.parse(span.timestamp)

/** The host of an external call: `server.address`, or the host of `url.full`. */
function hostOf(span: SpanRecord): string {
  const address = span.attributes['server.address']
  if (address) return address
  try {
    return new URL(span.attributes['url.full'] ?? '').hostname
  } catch {
    return ''
  }
}

/** A node with the absolute start: the start of the trace is known after the links. */
function nodeOf(span: SpanRecord): TraceNode {
  const start = startOf(span)
  return {
    span,
    id: span.spanId,
    name: span.name,
    service: span.serviceName,
    depth: 0,
    parent: null,
    children: [],
    startMs: start,
    durationMs: span.durationNs / 1e6,
    endMs: start + span.durationNs / 1e6,
    selfMs: 0,
    descendants: 0,
    error: span.statusCode === 'Error',
    hopFrom: '',
    missingParent: false,
    skewMs: 0,
  }
}

/** An external call with no server child: its service is the host that it calls. */
function nameExternalService(node: TraceNode, sdkServices: ReadonlySet<string>): void {
  if (node.span.kind !== 'Client' || node.children.length) return
  const host = hostOf(node.span)
  if (host && !sdkServices.has(host) && /\./.test(host) && !host.endsWith('.internal')) {
    node.service = host
  }
}

/** A child never starts before its parent, and it knows when its service is another one. */
function alignToParent(node: TraceNode, parent: TraceNode): void {
  if (node.startMs < parent.startMs) {
    node.skewMs = parent.startMs - node.startMs
    node.startMs = parent.startMs
    node.endMs = node.startMs + node.durationMs
  }
  if (parent.service !== node.service) node.hopFrom = parent.service
}

export class TraceModel {
  readonly nodes: TraceNode[] = []
  readonly roots: TraceNode[] = []
  readonly #byId = new Map<string, TraceNode>()
  readonly startEpochMs: number = 0
  readonly totalMs: number
  readonly spanCount: number
  readonly depthCount: number
  readonly services: ServiceTime[]
  readonly groups: SpanGroup[]
  /** The ids of the spans on the critical path. */
  readonly critical: Set<string>

  constructor(spans: readonly SpanRecord[]) {
    this.spanCount = spans.length

    for (const span of [...spans].sort((a, b) => startOf(a) - startOf(b))) {
      this.#byId.set(span.spanId, nodeOf(span))
    }
    for (const node of this.#byId.values()) this.#link(node)
    // The trace starts with its first root. A child that starts before its parent (clock skew)
    // does not move the start.
    this.startEpochMs = this.roots.length ? Math.min(...this.roots.map(r => r.startMs)) : 0
    for (const node of this.#byId.values()) {
      node.startMs -= this.startEpochMs
      node.endMs -= this.startEpochMs
    }
    const sdkServices = new Set(spans.map(s => s.serviceName))
    for (const node of this.#byId.values()) nameExternalService(node, sdkServices)
    for (const root of this.roots) this.#visit(root, 0)

    this.depthCount = this.nodes.reduce((max, n) => Math.max(max, n.depth + 1), 0)
    this.totalMs = this.nodes.reduce((max, n) => Math.max(max, n.endMs), 0)
    this.services = serviceTimes(this.nodes)
    this.groups = spanGroups(this.nodes)
    this.critical = criticalPath(this.roots)
  }

  /** Puts a node under its parent, or in the roots. */
  #link(node: TraceNode): void {
    const parentId = node.span.parentSpanId
    const parent = parentId ? this.#byId.get(parentId) : undefined
    if (parent) {
      node.parent = parent
      parent.children.push(node)
    } else {
      node.missingParent = Boolean(parentId)
      this.roots.push(node)
    }
  }

  /** Sets what depends on the parent and on the children, in tree order. Gives the spans below. */
  #visit(node: TraceNode, depth: number): number {
    node.depth = depth
    if (node.parent) alignToParent(node, node.parent)
    this.nodes.push(node)
    let below = 0
    for (const child of node.children) below += 1 + this.#visit(child, depth + 1)
    node.descendants = below
    node.selfMs = selfTime(node)
    return below
  }

  node(id: string): TraceNode | undefined {
    return this.#byId.get(id)
  }

  /** The first root: the span with no parent. */
  get root(): TraceNode | undefined {
    return this.roots.find(r => !r.missingParent) ?? this.roots[0]
  }

  /**
   * The span that the trace is about: the first request (a server or client span) in tree
   * order. A browser trace starts with an interaction, such as a click, and its request names it.
   */
  get head(): TraceNode | undefined {
    return this.nodes.find(n => n.span.kind === 'Server' || n.span.kind === 'Client') ?? this.root
  }

  get title(): string {
    return this.head?.name ?? ''
  }

  get titleService(): string {
    return this.head?.service ?? ''
  }

  /** The spans with an error status. */
  get errors(): TraceNode[] {
    return this.nodes.filter(n => n.error)
  }
}

/** The time of a span that no child covers. Children can overlap. */
function selfTime(node: TraceNode): number {
  const spans = node.children
    .map(c => [Math.max(c.startMs, node.startMs), Math.min(c.endMs, node.endMs)] as const)
    .filter(([a, b]) => b > a)
    .sort((a, b) => a[0] - b[0])
  let covered = 0
  let end = -Infinity
  for (const [a, b] of spans) {
    if (a > end) {
      covered += b - a
      end = b
    } else if (b > end) {
      covered += b - end
      end = b
    }
  }
  return Math.max(0, node.durationMs - covered)
}

function serviceTimes(nodes: readonly TraceNode[]): ServiceTime[] {
  const exec = new Map<string, number>()
  for (const n of nodes) exec.set(n.service, (exec.get(n.service) ?? 0) + n.selfMs)
  const total = [...exec.values()].reduce((a, b) => a + b, 0) || 1
  return [...exec.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([service, execMs]) => ({
      service,
      execMs,
      percent: Math.round((execMs / total) * 100),
      color: serviceColor(service),
    }))
}

const groupOf = (n: TraceNode): SpanGroup => ({
  service: n.service,
  name: n.name,
  count: 1,
  meanMs: n.durationMs,
  execMs: n.selfMs,
  percent: 0,
  errors: n.error ? 1 : 0,
  slowest: n,
})

function addToGroup(g: SpanGroup, n: TraceNode): void {
  g.meanMs = (g.meanMs * g.count + n.durationMs) / (g.count + 1)
  g.count += 1
  g.execMs += n.selfMs
  g.errors += n.error ? 1 : 0
  if (n.durationMs > g.slowest.durationMs) g.slowest = n
}

function spanGroups(nodes: readonly TraceNode[]): SpanGroup[] {
  const groups = new Map<string, SpanGroup>()
  const total = nodes.reduce((a, n) => a + n.selfMs, 0) || 1
  for (const n of nodes) {
    const key = `${n.service}\u0000${n.name}`
    const g = groups.get(key)
    if (g) addToGroup(g, n)
    else groups.set(key, groupOf(n))
  }
  // A stable sort: groups with the same exec time keep their tree order.
  return [...groups.values()]
    .map(g => ({ ...g, percent: Math.round((g.execMs / total) * 100) }))
    .sort((a, b) => b.execMs - a.execMs)
}

/**
 * The critical path: from the root, at each level the child with the longest duration. The PRD
 * said "the child that ends last", but a short span at the end (a log insert, a job send) then
 * hides the slow call. The longest child is the chain that sets the time of the trace.
 */
function criticalPath(roots: readonly TraceNode[]): Set<string> {
  const path = new Set<string>()
  let node: TraceNode | undefined = roots.reduce<TraceNode | undefined>(
    (best, r) => (!best || r.durationMs > best.durationMs ? r : best),
    undefined,
  )
  while (node) {
    path.add(node.id)
    node = node.children.reduce<TraceNode | undefined>(
      (best, c) => (!best || c.durationMs > best.durationMs ? c : best),
      undefined,
    )
  }
  return path
}

/** A number of ms from `100ms`, `1.5s` or `100`. */
const msOf = (text: string): number | null => {
  const m = /^(\d+(?:\.\d+)?)(ms|s)?$/.exec(text)
  if (!m) return null
  return Number(m[1]) * (m[2] === 's' ? 1000 : 1)
}

type SpanTest = (n: TraceNode) => boolean

/** The test of `duration:>100ms`. A value that is not a duration keeps no span. */
function durationTest(value: string): SpanTest {
  const m = /^(>=|<=|>|<)?(.+)$/.exec(value)
  const ms = msOf(m?.[2] ?? '')
  if (ms === null) return () => false
  switch (m?.[1]) {
    case '>':
      return n => n.durationMs > ms
    case '<':
      return n => n.durationMs < ms
    case '<=':
      return n => n.durationMs <= ms
    default:
      return n => n.durationMs >= ms
  }
}

/** The test of one word of a "Find a span" query. */
function spanTest(word: string): SpanTest {
  const [field, value = ''] = word.includes(':')
    ? (word.split(/:(.*)/s) as [string, string])
    : ['', word]
  if (field === 'service') return n => n.service.toLowerCase() === value.toLowerCase()
  if (field === 'status') return n => (value.toLowerCase() === 'error') === n.error
  if (field === 'duration') return durationTest(value)
  const text = word.toLowerCase()
  return n =>
    n.name.toLowerCase().includes(text) ||
    n.service.toLowerCase().includes(text) ||
    Object.values(n.span.attributes).some(v => v.toLowerCase().includes(text))
}

/**
 * The spans that a "Find a span" query keeps (FR-6). Each word must match: `service:<name>`,
 * `status:error` (or `status:ok`), `duration:>100ms` (or `<`, `>=`, `<=`), or a text that is in the
 * name, the service or a value of an attribute, in any letter case. An empty query keeps all.
 */
export function matchSpans(trace: TraceModel, query: string): Set<string> {
  const tests = query.trim().split(/\s+/).filter(Boolean).map(spanTest)
  return new Set(trace.nodes.filter(n => tests.every(t => t(n))).map(n => n.id))
}

/** The errors and their ancestors: "Errors only" keeps them (FR-6). */
export function errorPaths(trace: TraceModel): Set<string> {
  const keep = new Set<string>()
  for (const node of trace.errors) {
    for (let n: TraceNode | null = node; n && !keep.has(n.id); n = n.parent) keep.add(n.id)
  }
  return keep
}
