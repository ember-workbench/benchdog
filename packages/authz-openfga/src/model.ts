import { celCondition } from '@benchdog-ts/authz'
import { TypeName } from '@openfga/sdk'
import type { Condition, Policy } from '@benchdog-ts/authz'
import type {
  Condition as FgaCondition,
  RelationReference,
  TypeDefinition,
  Userset,
  WriteAuthorizationModelRequest,
} from '@openfga/sdk'

/** An OpenFGA object id. `*`, `#`, `:`, `%` and spaces are not safe in an id. */
export const objectId = (id: string): string =>
  id.replace(/[%*#: ]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)

const getCel = (parent: string, key: string) =>
  `dyn(${JSON.stringify(key)} in ${parent} ? ${parent}[${JSON.stringify(key)}] : null)`

/** The CEL of a `principal` or `resource` reference, or undefined. */
function ownedCel(root: string, rest: string[]): string | undefined {
  if (rest.length === 1 && (rest[0] === 'id' || rest[0] === 'tenant')) return getCel(root, rest[0])
  if (rest.length === 2 && rest[0] === 'attributes') return getCel(`${root}.attributes`, rest[1]!)
  return undefined
}

/** A reference of SPEC 11.3 as CEL on the request context. A missing value is null. */
export function refCel(path: string): string {
  const [root, ...rest] = path.split('.')
  const cel =
    root === 'context' && rest.length === 1
      ? getCel('context', rest[0]!)
      : root === 'principal' || root === 'resource'
        ? ownedCel(root, rest)
        : undefined
  if (cel === undefined) throw new Error(`Authz: "${path}" is not a reference of SPEC 11.3.`)
  return cel
}

/** True when a condition reads the resource. */
export function readsResource(c: Condition): boolean {
  const walk = (x: unknown): boolean => {
    if (Array.isArray(x)) return x.some(walk)
    if (typeof x !== 'object' || x === null) return false
    if ('ref' in x && typeof x.ref === 'string') return x.ref.startsWith('resource.')
    return Object.values(x).some(walk)
  }
  return walk(c)
}

const MAP_ANY = {
  type_name: TypeName.Map,
  generic_types: [{ type_name: TypeName.Any }],
}

/** The chain from a permission to the patterns that match it (SPEC 11.1), as `parent` tuples. */
export function patternChain(permission: string): TupleKey[] {
  const parts = permission.split('.')
  const patterns = [permission]
  for (let n = parts.length - 1; n >= 1; n--) patterns.push(`${parts.slice(0, n).join('.')}.*`)
  patterns.push('*')
  const out: TupleKey[] = []
  for (let i = 1; i < patterns.length; i++)
    out.push({
      user: `permission:${objectId(patterns[i]!)}`,
      relation: 'parent',
      object: `permission:${objectId(patterns[i - 1]!)}`,
    })
  return out
}

/** A tuple key of the OpenFGA API. */
export interface TupleKey {
  user: string
  relation: string
  object: string
  condition?: { name: string }
}

export interface OpenFgaModel {
  /** The authorization model (JSON, schema 1.1). */
  model: WriteAuthorizationModelRequest
  /** The tuples of the policy: role permissions and rules. The sync writes them. */
  tuples: TupleKey[]
}

/**
 * The default model (SPEC 11.5) for OpenFGA, and the policy as tuples.
 *
 * - `role:<name>#assignee` has the permission patterns of the role (`granted`).
 * - Each rule is an object `rule:<n>`. `user:*` is `active` on it with a CEL condition. The rule
 *   is `granted` or `denied` on its permission patterns.
 * - A permission pattern is a `permission` object. A check gives the chain from the permission
 *   to its patterns (`parent`) as contextual tuples, so `granted from parent` matches the
 *   patterns (SPEC 11.1).
 * - Rules that read the resource use the relations `granted_r` and `denied_r`. A plan cannot
 *   give the resource attributes to OpenFGA, so the plan uses the rules that do not read the
 *   resource, and `linked_r` (with no condition) to find the others.
 */
export function openFgaModel(policy: Policy): OpenFgaModel {
  const conditions: Record<string, FgaCondition> = {}
  // `user:*` with no condition keeps an entry point when the policy has no rules.
  const active: RelationReference[] = [{ type: 'user', wildcard: {} }]
  const tuples = roleTuples(policy)
  policy.rules.forEach((rule, i) => {
    const name = `bd_rule_${i}`
    conditions[name] = ruleCondition(name, rule)
    active.push({ type: 'user', wildcard: {}, condition: name })
    tuples.push(...ruleTuples(rule, i, name))
  })
  const model: WriteAuthorizationModelRequest = {
    schema_version: '1.1',
    type_definitions: typeDefinitions(active),
    conditions,
  }
  return { model, tuples }
}

const perm = (pattern: string) => `permission:${objectId(pattern)}`

/** The `granted` tuples of the roles. */
function roleTuples(policy: Policy): TupleKey[] {
  return Object.entries(policy.roles).flatMap(([role, { permissions }]) =>
    permissions.map(p => ({
      user: `role:${objectId(role)}#assignee`,
      relation: 'granted',
      object: perm(p),
    })),
  )
}

/** The CEL condition of one rule. */
function ruleCondition(name: string, rule: Policy['rules'][number]): FgaCondition {
  return {
    name,
    expression: celCondition(rule.when, refCel),
    parameters: { principal: MAP_ANY, resource: MAP_ANY, context: MAP_ANY },
  }
}

/** The tuples of one rule: its `active` and `linked` tuples, and its permission tuples. */
function ruleTuples(rule: Policy['rules'][number], i: number, name: string): TupleKey[] {
  const out: TupleKey[] = [
    { user: 'user:*', relation: 'active', object: `rule:${i}`, condition: { name } },
    { user: 'user:*', relation: 'linked', object: `rule:${i}` },
  ]
  const reads = readsResource(rule.when)
  const relation = (rule.effect === 'deny' ? 'denied' : 'granted') + (reads ? '_r' : '')
  for (const p of rule.permissions) {
    out.push({ user: `rule:${i}#active`, relation, object: perm(p) })
    if (reads) out.push({ user: `rule:${i}#linked`, relation: `${relation}_any`, object: perm(p) })
  }
  return out
}

const fromParent = (relation: string) => ({
  tupleToUserset: { tupleset: { relation: 'parent' }, computedUserset: { relation } },
})

const inherited = (self: Userset, relation: string): Userset => ({
  union: { child: [self, fromParent(relation)] },
})

const either = (a: string, b: string): Userset => ({
  union: { child: [{ computedUserset: { relation: a } }, { computedUserset: { relation: b } }] },
})

const INHERITED_RELATIONS = [
  'granted',
  'denied',
  'granted_r',
  'denied_r',
  'granted_r_any',
  'denied_r_any',
]

const activeOnly = (): RelationReference[] => [{ type: 'rule', relation: 'active' }]
const linkedOnly = (): RelationReference[] => [{ type: 'rule', relation: 'linked' }]

/** The type definitions of the model. `active` lists the user types of `rule#active`. */
function typeDefinitions(active: RelationReference[]): TypeDefinition[] {
  const self = { this: {} }
  return [
    { type: 'user' },
    {
      type: 'role',
      relations: { assignee: self },
      metadata: { relations: { assignee: { directly_related_user_types: [{ type: 'user' }] } } },
    },
    {
      type: 'rule',
      relations: { active: self, linked: self },
      metadata: {
        relations: {
          active: { directly_related_user_types: active },
          linked: { directly_related_user_types: [{ type: 'user', wildcard: {} }] },
        },
      },
    },
    permissionType(self),
  ]
}

function permissionType(self: Userset): TypeDefinition {
  return {
    type: 'permission',
    relations: {
      parent: self,
      ...Object.fromEntries(INHERITED_RELATIONS.map(r => [r, inherited(self, r)])),
      // A check gives the resource, so it uses all the rules.
      check_granted: either('granted', 'granted_r'),
      check_denied: either('denied', 'denied_r'),
    },
    metadata: {
      relations: {
        parent: { directly_related_user_types: [{ type: 'permission' }] },
        granted: {
          directly_related_user_types: [
            { type: 'user' },
            { type: 'role', relation: 'assignee' },
            ...activeOnly(),
          ],
        },
        denied: { directly_related_user_types: activeOnly() },
        granted_r: { directly_related_user_types: activeOnly() },
        denied_r: { directly_related_user_types: activeOnly() },
        granted_r_any: { directly_related_user_types: linkedOnly() },
        denied_r_any: { directly_related_user_types: linkedOnly() },
      },
    },
  }
}
