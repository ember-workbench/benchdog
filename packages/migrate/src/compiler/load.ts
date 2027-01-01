import { createHash } from 'node:crypto'

import { Ajv2020 } from 'ajv/dist/2020.js'
import { parse as parseYaml } from 'yaml'

import { ExprError, parseExpr } from '../expr.js'
import type { Expr } from '../expr.js'
import { validatePlan } from '../plan.js'
import type { Plan, Transform } from '../types.js'
import { PLAN_SCHEMA } from './plan-schema.js'

export interface PlanProblem {
  /** `schema`, a code of `validatePlan`, or a code of the expression grammar. */
  code: string
  message: string
}

const ajv = new Ajv2020({ allErrors: true, strict: true, allowUnionTypes: true })
ajv.addFormat('date', /^\d{4}-\d{2}-\d{2}$/)
const validateSchema = ajv.compile(PLAN_SCHEMA)

const MESSAGES: Record<string, string> = {
  shape_table: 'The shape and the tables do not agree.',
  shape_store: 'Only a cross_store plan has two stores, and it must have two.',
  join_key: 'A move_field plan needs target.joinKey.',
  column_collision: 'A target column has the name of a source column.',
  column_duplicate: 'A target column is in the plan two times.',
  forward_columns: 'transform.forward needs one expression for each target column.',
  reverse_columns: 'transform.reverse needs one expression for each source column.',
  hook_trigger: 'A hook runs only in app code. It cannot go with trigger sync.',
  trigger_unsupported: 'The store cannot sync with a trigger.',
  ramp_order: 'The ramp must go up and must end at 100.',
  batch_bounds: 'The batch must be between minBatch and maxBatch.',
  throttle_unsupported: 'The store does not have one of the throttle signals.',
}

/** Reads the text of a plan file (YAML, which includes JSON). */
export function parsePlanText(text: string): unknown {
  return parseYaml(text)
}

/** The parsed expressions of a plan: forward, reverse and the invariants. */
export interface PlanExpressions {
  forward: Record<string, Expr> | null
  reverse: Record<string, Expr> | null
  invariants: Expr[]
}

/** Parses one expression. An error of the grammar goes to `problems`, with its place. */
function parseAt(text: string, where: string, problems: PlanProblem[]): Expr | null {
  try {
    return parseExpr(text)
  } catch (error) {
    if (!(error instanceof ExprError)) throw error
    problems.push({ code: error.code, message: `${where}: ${error.message}` })
    return null
  }
}

const parseColumns = (
  transform: Transform,
  where: string,
  problems: PlanProblem[],
): Record<string, Expr> | null => {
  if ('hook' in transform) return null
  const out: Record<string, Expr> = {}
  for (const [column, text] of Object.entries(transform.columns)) {
    const e = parseAt(text, `${where}.${column}`, problems)
    if (e) out[column] = e
  }
  return out
}

const parseInvariants = (texts: readonly string[], problems: PlanProblem[]): Expr[] =>
  texts
    .map((text, index) => parseAt(text, `verify.invariants[${index}]`, problems))
    .filter(e => e !== null)

const schemaProblems = (): PlanProblem[] =>
  (validateSchema.errors ?? []).map(error => ({
    code: 'schema',
    message: `${error.instancePath || '/'} ${error.message ?? 'is not valid'}`,
  }))

/**
 * Checks a value against the plan schema, the plan rules and the expression grammar. The
 * result has the plan and its expressions when there is no problem.
 */
export function checkPlan(
  value: unknown,
): { ok: true; plan: Plan; expressions: PlanExpressions } | { ok: false; problems: PlanProblem[] } {
  if (!validateSchema(value)) return { ok: false, problems: schemaProblems() }
  const plan = value as unknown as Plan
  const problems: PlanProblem[] = validatePlan(plan).map(code => ({
    code,
    message: MESSAGES[code] ?? code,
  }))
  const forward = parseColumns(plan.transform.forward, 'transform.forward', problems)
  const reverse = parseColumns(plan.transform.reverse, 'transform.reverse', problems)
  const invariants = parseInvariants(plan.verify?.invariants ?? [], problems)
  if (problems.length > 0) return { ok: false, problems }
  return { ok: true, plan, expressions: { forward, reverse, invariants } }
}

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/**
 * The SHA-256 of a plan, over its JSON with sorted keys. An approval is for this hash, so the
 * plan that a person reviewed is the plan that runs.
 */
export function planHash(plan: Plan): string {
  return createHash('sha256').update(canonical(plan)).digest('hex')
}
