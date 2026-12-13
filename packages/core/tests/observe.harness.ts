import { readFileSync, readdirSync } from 'node:fs'

import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import type { EnvConfig, Selector } from '@harnessed-ts/core'

import {
  OBSERVE_VERSION,
  browserAttributes,
  captureErrors,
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
  captureHeaders,
  captureRules,
  clientPayload,
  cutText,
  frustrationSignals,
  networkAllowed,
  replayChunkSummary,
  replaySampled,
  urlPatternValid,
  consentDecision,
  consentMode,
  eventRecord,
  initialConsent,
  fingerprint,
  fingerprintText,
  redact,
  replayMasked,
  shouldExpose,
  validateEvent,
} from '../src/index.js'
import type {
  ClientPayload,
  ConsentDecision,
  ConsentMode,
  ConsentModeKeys,
  ConsentState,
  EventInput,
  EventRecord,
  EventValidation,
  EventsFile,
  Exposure,
  FlagSet,
  IssueError,
  Json,
  ObserveRules,
  ReplayElement,
} from '../src/index.js'

const spec = new URL('../../../spec/', import.meta.url)
const read = (path: string): unknown => JSON.parse(readFileSync(new URL(path, spec), 'utf8'))

// The JSON Schemas of spec/schema, compiled as scripts/spec.test.mjs compiles them.
const ajv = new Ajv2020({ allErrors: true, strict: true, allowUnionTypes: true })
addFormats(ajv)
// Only the files at the top: schema/authz/ has the Authz schemas, which Observe does not use.
for (const file of readdirSync(new URL('schema/', spec)).filter(f => f.endsWith('.json'))) {
  ajv.addSchema(read(`schema/${file}`) as object)
}

/**
 * The Observe rules of the core, as a harness, so that the tests check them with `should`. The
 * rules are pure functions, so no method uses a driver or the host.
 */
export class ObserveCoreHarness extends ComponentHarness {
  static create(): ObserveCoreHarness {
    return new ObserveCoreHarness({ driver: 'none' })
  }

  /** The errors of a value against `spec/schema/<name>.schema.json`, or `''` when it is valid. */
  async schemaErrors(name: string, value: unknown): Promise<string> {
    const validate = ajv.getSchema(
      `https://ember-workbench.dev/benchdog/schema/${name}.schema.json`,
    )
    if (!validate) return `No schema ${name}`
    return validate(value) ? '' : ajv.errorsText(validate.errors)
  }

  /** The case names that are in a file of `spec/vectors/observe/` more than once. */
  async duplicateCaseNames(): Promise<string[]> {
    return readdirSync(new URL('vectors/observe/', spec)).flatMap(file => {
      const { cases } = read(`vectors/observe/${file}`) as { cases: { name: string }[] }
      const names = cases.map(c => c.name)
      return names.filter((n, i) => names.indexOf(n) !== i).map(n => `${file}: ${n}`)
    })
  }

  async version(): Promise<string> {
    return OBSERVE_VERSION
  }

  /** The browser attributes of an error record (OBSERVE.md section 8.4). */
  async browserAttributes(userAgent: string): Promise<Record<string, string>> {
    return browserAttributes(userAgent)
  }

  async validateEvent(
    file: EventsFile,
    name: string,
    properties: unknown,
  ): Promise<EventValidation> {
    return validateEvent(file, name, properties)
  }

  /** `shouldExpose` for each evaluation in order, with one new `seen` set. */
  async exposeAll(evaluations: Exposure[]): Promise<boolean[]> {
    const seen = new Set<string>()
    return evaluations.map(e => shouldExpose(seen, e))
  }

  async consentDecision(state: ConsentState, kind: string): Promise<ConsentDecision> {
    return consentDecision(state, kind)
  }

  async redact(input: Record<string, unknown>, rules: ObserveRules): Promise<Record<string, Json>> {
    return redact(input, rules)
  }

  /** `error` when `redact` refuses the rules, else `ok`. */
  async redactOutcome(input: Record<string, unknown>, rules: ObserveRules): Promise<string> {
    return redact(input, rules).then(
      () => 'ok',
      () => 'error',
    )
  }

  async replayMasked(unmask: string[], path: ReplayElement[]): Promise<boolean> {
    return replayMasked(unmask, path)
  }

  async initialConsent(mode: ConsentMode, gpc: boolean): Promise<ConsentState> {
    return initialConsent(mode, gpc)
  }

  async consentMode(state: ConsentState): Promise<ConsentModeKeys> {
    return consentMode(state)
  }

  async eventRecord(event: EventInput): Promise<EventRecord> {
    return eventRecord(event)
  }

  async fingerprintText(error: IssueError): Promise<string> {
    return fingerprintText(error)
  }

  async fingerprint(error: IssueError): Promise<string> {
    return fingerprint(error)
  }

  async clientPayload(
    flagSet: FlagSet,
    context: { actor: { id: string } },
    now: string,
    rules?: ObserveRules,
  ): Promise<ClientPayload> {
    return clientPayload(flagSet, context, {
      clock: () => Date.parse(now),
      ...(rules ? { rules } : {}),
    })
  }
}

/** The capture functions of OBSERVE.md sections 5.3, 8.2 and 8.3, by name, for `capture.json`. */
const CAPTURE_FUNCTIONS: Record<string, (...args: never[]) => unknown> = {
  captureRules,
  captureHeaders,
  captureErrors,
  urlPatternValid,
  networkAllowed,
  cutText,
  replaySampled,
  replayChunkSummary,
  frustrationSignals,
}

/** The capture rules of the core as a harness: one call of a capture function by its name. */
export class CaptureCoreHarness extends ComponentHarness {
  static create(): CaptureCoreHarness {
    return new CaptureCoreHarness({ driver: 'none' })
  }

  /** The result of the function `name` with `args`. A JSON `null` argument is `undefined`. */
  async call(name: string, args: unknown[]): Promise<unknown> {
    const fn = CAPTURE_FUNCTIONS[name]
    if (!fn) return `No capture function ${name}`
    return (fn as (...a: unknown[]) => unknown)(...args.map(a => (a === null ? undefined : a)))
  }
}

/** The functions of OBSERVE.md section 11 (code origin and code links), by name, for `code.json`. */
const CODE_FUNCTIONS: Record<string, (...args: never[]) => unknown> = {
  codeOrigin,
  inApp,
  frameList,
  contextWindow,
  sourcePath,
  mapPath,
  hostLink,
  httpsRemote,
  releaseCode,
  readFrames,
  recordCode,
}

/** The code links of the core as a harness: one call of a function of section 11 by its name. */
export class CodeCoreHarness extends ComponentHarness {
  static create(): CodeCoreHarness {
    return new CodeCoreHarness({ driver: 'none' })
  }

  /** The result of the function `name` with `args`. */
  async call(name: string, args: unknown[]): Promise<unknown> {
    const fn = CODE_FUNCTIONS[name]
    if (!fn) return `No code function ${name}`
    return (fn as (...a: unknown[]) => unknown)(...args)
  }
}

// The host is not used. A harness class must have one.
const host: Selector = testId('benchdog-observe')
Harness({ host })(
  CaptureCoreHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)
Harness({ host })(
  CodeCoreHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)
Harness({ host })(
  ObserveCoreHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)
