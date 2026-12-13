export { OptionError, SalesforceError } from './errors.js'
export {
  DEFAULT_ASSERTION_LIFETIME_SECONDS,
  PRODUCTION_LOGIN_URL,
  SANDBOX_LOGIN_URL,
  jwtAssertion,
  jwtBearerAuth,
  sessionAuth,
} from './auth.js'
export type { Auth, FetchLike, JwtBearerOptions, Session, SessionProvider } from './auth.js'
export {
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_WAIT_TIMEOUT_MS,
  SalesforceClient,
  TERMINAL_STATES,
} from './client.js'
export type {
  ClientOptions,
  IngestJobInput,
  IngestOperation,
  JobInfo,
  QueryPage,
  QueryPageOptions,
  ResultKind,
  WaitOptions,
} from './client.js'
export { INGEST_NULL, parseCsv, parseCsvRecords, writeCsv } from './csv.js'
export type { CsvWriteOptions } from './csv.js'
export {
  quoteName,
  quoteTable,
  salesforceName,
  soqlDateTime,
  soqlString,
  sqlName,
} from './identifiers.js'
export { CHECKPOINT_TABLE, JOBS_TABLE, OUTBOX_TABLE, ensureTables } from './tables.js'
export { extract, readCheckpoint } from './extract.js'
export type { Checkpoint, ExtractOptions, ExtractResult } from './extract.js'
export {
  DEFAULT_LOOKUP_CHUNK,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_MAX_RECORDS_PER_JOB,
  enqueue,
  relay,
} from './destination.js'
export type { OutboxEntry, OutboxOp, RelayJob, RelayOptions, RelayResult } from './destination.js'
export { DEFAULT_SAMPLE_SIZE, DEFAULT_SQL_PAGE_SIZE, sameValue, verify } from './verify.js'
export type { Mismatch, VerifyOptions, VerifyResult } from './verify.js'
export { DEFAULT_RECENT_JOBS, allocations, errorMix, signals, throttleState } from './throttle.js'
export type {
  Allocation,
  ErrorMix,
  Signals,
  SignalsOptions,
  ThrottleOptions,
  ThrottleState,
} from './throttle.js'
