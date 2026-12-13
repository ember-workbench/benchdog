"""The types of Benchdog Migrate.

Data crosses the API as plain dicts with the same camelCase keys as the JSON vectors in
`spec/vectors/migrate/`.
"""

from typing import Final, Literal, NotRequired, TypeAlias, TypedDict

ForwardPhase: TypeAlias = Literal[
    "planned",
    "expanded",
    "dual_writing",
    "backfilling",
    "backfilled",
    "verifying",
    "reads_ramping",
    "cut_over",
    "soaking",
    "cleanup_merged",
    "contracted",
    "closed",
]
Phase: TypeAlias = ForwardPhase | Literal["rolled_back"]

PHASES: Final[tuple[ForwardPhase, ...]] = (
    "planned",
    "expanded",
    "dual_writing",
    "backfilling",
    "backfilled",
    "verifying",
    "reads_ramping",
    "cut_over",
    "soaking",
    "cleanup_merged",
    "contracted",
    "closed",
)
"""The phases of a migration, in order. `rolled_back` is the second end state."""

Status: TypeAlias = Literal["active", "paused", "failed"]

STATUSES: Final[tuple[Status, ...]] = ("active", "paused", "failed")

Shape: TypeAlias = Literal["same_table", "move_field", "table_rewrite", "cross_store"]
StoreName: TypeAlias = Literal["postgres", "mysql", "sqlite", "redis", "salesforce"]
MigratorName: TypeAlias = Literal[
    "rails", "django", "prisma", "drizzle", "kysely", "alembic", "sql", "salesforce"
]
Throttle: TypeAlias = Literal[
    "replication_lag", "lock_waits", "load", "observe_guard", "api_allocation", "fixed"
]


class HookTransform(TypedDict):
    """The name of a hook in the host code."""

    hook: str


class ColumnsTransform(TypedDict):
    """One expression for each column."""

    columns: dict[str, str]


Transform: TypeAlias = HookTransform | ColumnsTransform


class TargetColumn(TypedDict):
    name: str
    type: str
    null: NotRequired[bool]
    limit: NotRequired[int]
    precision: NotRequired[int]
    scale: NotRequired[int]


class CompareRules(TypedDict, total=False):
    trim: bool
    emptyIsNull: bool
    caseInsensitive: bool
    numericStrings: bool
    numericScale: int
    timestampPrecision: Literal["s", "ms", "us"]


class PlanAdapter(TypedDict):
    migrator: MigratorName
    store: StoreName


class PlanSource(TypedDict):
    store: NotRequired[StoreName]
    table: str
    columns: list[str]
    key: NotRequired[str]


class PlanTarget(TypedDict):
    store: NotRequired[StoreName]
    table: str
    columns: list[TargetColumn]
    key: NotRequired[str]
    joinKey: NotRequired[str]


class PlanTransform(TypedDict):
    forward: Transform
    reverse: Transform


class PlanSync(TypedDict, total=False):
    mode: Literal["app", "trigger"]
    bulkGuard: Literal["patch", "lint", "off"]
    triggerNet: bool


class BackfillLimits(TypedDict):
    replicationLagMs: float
    lockWaits: float
    load: float
    apiRemaining: float


class PlanBackfillLimits(TypedDict, total=False):
    replicationLagMs: float
    lockWaits: float
    load: float
    apiRemaining: float


class PlanBackfill(TypedDict, total=False):
    batch: int
    minBatch: int
    maxBatch: int
    targetBatchMs: float
    sleepMs: float
    backoffMs: float
    runner: Literal["sidekiq", "celery", "bullmq", "cli"]
    throttle: list[Throttle]
    limits: PlanBackfillLimits


class PlanShadowReads(TypedDict, total=False):
    ramp: list[float]
    minSamples: int


class PlanMismatchBudget(TypedDict, total=False):
    offline: int
    shadowRate: float


class PlanVerify(TypedDict, total=False):
    invariants: list[str]
    fullDiff: bool
    shadowReads: PlanShadowReads
    mismatchBudget: PlanMismatchBudget
    soakHours: float
    compare: CompareRules


class Plan(TypedDict):
    """A plan that `spec/schema/migrate/plan.schema.json` accepts."""

    id: str
    spec: Literal[1]
    shape: Shape
    adapter: PlanAdapter
    source: PlanSource
    target: PlanTarget
    transform: PlanTransform
    sync: NotRequired[PlanSync]
    backfill: NotRequired[PlanBackfill]
    verify: NotRequired[PlanVerify]
    flag: str
    owner: str
    deadline: NotRequired[str]


class BackfillConfig(TypedDict):
    batch: int
    minBatch: int
    maxBatch: int
    targetBatchMs: float
    sleepMs: float
    backoffMs: float
    throttle: list[Throttle]
    limits: BackfillLimits


class VerifyPolicy(TypedDict):
    """What the gates of the phase machine ask for. It comes from the `verify` section of a plan."""

    fullDiff: bool
    shadowReads: bool
    minSamples: int
    offlineBudget: int
    shadowRate: float
    soakHours: float


class Actor(TypedDict):
    kind: Literal["person", "automation"]
    id: str


class WriterFacts(TypedDict):
    registered: int
    ready: int


class JobFacts(TypedDict):
    total: int
    succeeded: int


class ShadowFacts(TypedDict):
    compared: int
    mismatches: int


class Facts(TypedDict, total=False):
    """The facts that the gates read. A fact that is not there, or is None, closes its gate."""

    expandApplied: bool | None
    writers: WriterFacts | None
    oldBuildsDrained: bool | None
    jobs: JobFacts | None
    rowsRemaining: int | None
    invariantsPassed: bool | None
    offlineMismatches: int | None
    fullDiffPassed: bool | None
    shadow: ShadowFacts | None
    readPercent: float | None
    reverseVerifyRunning: bool | None
    soakHoursElapsed: float | None
    reverseMismatches: int | None
    referenceCount: int | None
    cleanupDeployed: bool | None
    dropApplied: bool | None
    flagArchived: bool | None
    scaffoldingRemoved: bool | None


Action: TypeAlias = Literal["advance", "retreat", "rollback", "pause", "resume", "fail", "retry"]


class MigrationState(TypedDict):
    phase: Phase
    status: Status


class Approval(TypedDict):
    by: str


class TransitionRequest(TypedDict):
    action: Action
    to: NotRequired[Phase]
    actor: Actor
    approval: NotRequired[Approval | None]
    facts: NotRequired[Facts | None]


TransitionCode: TypeAlias = Literal[
    "unknown_phase",
    "unknown_action",
    "terminal",
    "not_next",
    "not_active",
    "person_required",
    "gate_failed",
    "approval_required",
    "self_approval",
    "no_edge",
    "bad_status",
]

Gate: TypeAlias = Literal[
    "expand_applied",
    "writers_ready",
    "old_builds_drained",
    "jobs_succeeded",
    "backfill_finalized",
    "invariants_passed",
    "offline_mismatches",
    "full_diff_passed",
    "shadow_mismatches",
    "reads_at_100",
    "reverse_verify_running",
    "soak_elapsed",
    "reverse_mismatches",
    "reference_scan_clean",
    "cleanup_deployed",
    "drop_applied",
    "flag_archived",
    "scaffolding_removed",
]


class TransitionOk(TypedDict):
    ok: Literal[True]
    phase: Phase
    status: Status


class TransitionRefused(TypedDict):
    ok: Literal[False]
    code: TransitionCode
    missing: NotRequired[list[Gate]]


TransitionResult: TypeAlias = TransitionOk | TransitionRefused

ReadMode: TypeAlias = Literal["old", "shadow", "new"]


class Behaviour(TypedDict):
    """What the app does in a phase."""

    write: Literal["old", "both", "new"]
    """The fields that a write goes to."""
    authority: Literal["old", "new"]
    """The side that the other side is computed from."""
    read: ReadMode
    backfill: bool
    """True when the backfill runner can run a batch."""


class Capabilities(TypedDict):
    transactionalDdl: bool
    triggerSync: bool
    serverSideTransform: bool
    partialBatchSuccess: bool
    asyncApply: bool
    softDeleteWindowDays: int
    throttle: list[Throttle]


PlanCode: TypeAlias = Literal[
    "shape_table",
    "shape_store",
    "join_key",
    "column_collision",
    "column_duplicate",
    "forward_columns",
    "reverse_columns",
    "hook_trigger",
    "trigger_unsupported",
    "ramp_order",
    "batch_bounds",
    "throttle_unsupported",
]


class BackfillJob(TypedDict):
    batchSize: int


class BackfillSignals(TypedDict, total=False):
    """The signals that the backfill runner reads. A signal that is not there does not stop it."""

    observeGuard: Literal["ok", "harm"] | None
    replicationLagMs: float | None
    lockWaits: float | None
    load: float | None
    apiRemaining: float | None
    lastBatchMs: float | None


class RunBatch(TypedDict):
    action: Literal["run"]
    batchSize: int
    sleepMs: float


class WaitBatch(TypedDict):
    action: Literal["wait"]
    reason: Throttle
    sleepMs: float


class PauseBatch(TypedDict):
    action: Literal["pause"]
    reason: Throttle


BatchDecision: TypeAlias = RunBatch | WaitBatch | PauseBatch
