/**
 * The version of `spec/VERSION` that this package follows. The Ruby and Python cores have the
 * same constant, and each test suite checks it against that file.
 */
export const SPEC_VERSION = '1'

export * from './types.js'
export { bucket, crc32 } from './bucket.js'
export { evaluate } from './evaluate.js'
export type { EvaluateOptions } from './evaluate.js'
export {
  GENESIS_HASH,
  canonicalJson,
  hashAuditEntry,
  sealAuditEntry,
  verifyAuditChain,
} from './audit.js'
export type { AuditAction, AuditEntry, AuditSource, ChainResult } from './audit.js'
export { createBenchdog } from './client.js'
export type { Benchdog, BenchdogOptions } from './client.js'
export { defineFlags } from './define.js'
export type { BooleanKey, FlagDeclaration, FlagDeclarations, ValueOf } from './define.js'
export { CLIENT_TAG, clientPayload } from './payload.js'
export {
  OBSERVE_VERSION,
  consentDecision,
  consentMode,
  eventRecord,
  initialConsent,
  fingerprint,
  fingerprintText,
  otlpAttributes,
  otlpValue,
  isUnmaskSelector,
  replayMasked,
  shouldExpose,
  validateEvent,
} from './observe.js'
export type {
  ConsentDecision,
  ConsentMode,
  ConsentModeKeys,
  ConsentState,
  EventErrorCode,
  EventInput,
  EventRecord,
  EventSchema,
  EventType,
  EventValidation,
  EventsFile,
  Exposure,
  IssueError,
  IssueFrame,
  OtlpAnyValue,
  OtlpAttribute,
  ReplayElement,
} from './observe.js'
export { DETECTORS, MASK, redact } from './redact.js'
export { browserAttributes, deviceName, userAgentInfo } from './user-agent.js'
export type { UserAgentInfo } from './user-agent.js'
export {
  BENCHDOG_EVENT_TAG,
  CAPTURE_LIMITS,
  CONSOLE_LEVELS,
  CONSOLE_PLUGIN,
  CUT_MARK,
  DENIED_HEADERS,
  INACTIVITY_MS,
  SIGNAL_LIMITS,
  benchdogEvent,
  captureErrors,
  captureHeaders,
  captureRules,
  consoleLevel,
  cutText,
  failedStatus,
  frustrationSignals,
  isUserInput,
  networkAllowed,
  replayChunkSummary,
  replaySampled,
  urlPatternValid,
} from './capture.js'
export type {
  BenchdogEvent,
  BenchdogEventKind,
  CaptureRules,
  ConsoleLevel,
  FrustrationSignal,
  ReplayChunkSummary,
  ReplayEvent,
  RequestInitiator,
  ResolvedCaptureRules,
  SignalInput,
} from './capture.js'
export { EXPOSURE_EVENT, createExposureLogger, createTracker, otlpHttpSender } from './track.js'
export {
  MemoryObserveConfigStore,
  applyObserveChange,
  alertTransition,
  checkPattern,
  issueState,
  maskTarget,
  publicChannel,
  observeAuditEntry,
} from './observe-config.js'
export type {
  AlertChannel,
  AlertCondition,
  AlertRule,
  AlertsConfig,
  IssueState,
  IssueStatus,
  ObserveAuditEntry,
  ObserveConfig,
  ObserveConfigChange,
  ObserveConfigStore,
  ReleaseCodeRecord,
} from './observe-config.js'
export type { EventIdentity, OtlpHttpSenderOptions, Tracker, TrackerOptions } from './track.js'
export type { Detector, ObserveRules, RedactRule } from './redact.js'
export type { ClientPayload } from './payload.js'
export type {
  Experiment,
  ExperimentQuery,
  ExperimentUnit,
  AiModelUsage,
  AlertMetric,
  ReplayChunk,
  ReplayErrorQuery,
  ReplayList,
  ReplayMeta,
  ReplayPageLoad,
  ReplayQuery,
  ReplaySignal,
  ReplaySummary,
  TraceFacets,
  TraceHour,
  TraceQuery,
  TraceSummary,
  CodeFile,
  CodeLine,
  CodeQuery,
  BrowserCount,
  IssueBrowserQuery,
  IssueEventQuery,
  IssueGroup,
  IssueHour,
  IssueRelease,
  SourceMap,
  SourceMapRelease,
  SourceMapStore,
  Metric,
  AliasEntry,
  ConsentEntry,
  PrivacyStore,
  SubjectExport,
  EventCount,
  EventCountQuery,
  EventUsers,
  ExposureCount,
  HourCount,
  LogQuery,
  LogRecord,
  ObserveStore,
  RejectCount,
  SpanRecord,
  TimeRange,
} from './observe-store.js'
export {
  FINGERPRINT_ATTRIBUTE,
  MAX_EVENT_USER_NAMES,
  MAX_EXPOSURE_FLAGS,
  MAX_ISSUE_BROWSERS,
  MAX_ISSUE_HOUR_ISSUES,
  MAX_TRACE_HOURS,
  hasTraceHours,
  MAX_CODE_FILES,
  MAX_CODE_LINES,
  MAX_FACET_DURATIONS,
  REJECT_ATTRIBUTE,
  REPLAY_EVENT,
  REPLAY_ID_ATTRIBUTE,
} from './observe-store.js'
export {
  ALL_CAPABILITIES,
  MemoryChangeFeed,
  MemoryStore,
  NotFoundError,
  applyChange,
  describeChange,
  nextAuditEntry,
} from './store.js'
export type { AuditInput, Capability, Change, ChangeFeed, FlagStore } from './store.js'
export { applySchedule } from './evaluate.js'
export { SCHEDULER_ACTOR, applyDueSchedules, startScheduler } from './schedule.js'
export type { SchedulerOptions } from './schedule.js'
export { exposure, writeRolloutStep } from './rollout.js'
export {
  MemoryMetricStore,
  ROLLOUT_HOLD_MS,
  checkGuard,
  haltedFlag,
  lastExposureChange,
  metricMinute,
  rollbackFlag,
  rolloutComplete,
} from './guards.js'
export type { Guard, GuardHealth, MetricSample, MetricStore, MetricTotal } from './guards.js'
export { MemoryApprovalStore } from './approvals.js'
export type { Approval, ApprovalState, ApprovalStore } from './approvals.js'
export { MemoryUsageStore, mergeUsage, staleFlags } from './usage.js'
export type { FlagUsage, UsageEntry, UsageStore } from './usage.js'
export {
  auditCsv,
  csvCell,
  describeEntry,
  httpSink,
  slackSink,
  teamsSink,
  signWebhook,
  verifyWebhookSignature,
  webhookSink,
  withAuditSinks,
} from './sinks.js'
export type { AuditSink, SinkedStore } from './sinks.js'
export {
  CONTEXT_FRAMES,
  CONTEXT_LINE_CHARS,
  COMMIT,
  FRAMES_ATTRIBUTE,
  MAX_FRAMES,
  codeHost,
  codeOrigin,
  contextWindow,
  frameList,
  hostLink,
  httpsRemote,
  inApp,
  mapPath,
  readFrames,
  recordCode,
  releaseCode,
  sourcePath,
} from './code-links.js'
export type {
  CodeFrame,
  CodeHostKind,
  CodeOrigin,
  FrameContext,
  PathMap,
  ReleaseCode,
} from './code-links.js'
