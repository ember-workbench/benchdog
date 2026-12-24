// A small JSON Schema check for the tests. It knows only the keywords that
// `spec/schema/migrate/admin.schema.json` uses.

interface Schema {
  $ref?: string
  $defs?: Record<string, Schema>
  type?: string | string[]
  enum?: unknown[]
  const?: unknown
  pattern?: string
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
  required?: string[]
  properties?: Record<string, Schema>
  additionalProperties?: boolean
  items?: Schema
  anyOf?: Schema[]
  allOf?: Schema[]
}

const KNOWN = new Set([
  '$ref',
  '$defs',
  '$schema',
  '$id',
  'title',
  'description',
  'type',
  'enum',
  'const',
  'pattern',
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'required',
  'properties',
  'additionalProperties',
  'items',
  'anyOf',
  'allOf',
])

const typeOf = (value: unknown): string =>
  value === null
    ? 'null'
    : Array.isArray(value)
      ? 'array'
      : Number.isInteger(value)
        ? 'integer'
        : typeof value

/**
 * The errors of a value against a definition of a schema file: `<path>: <problem>`. An empty
 * list says that the value is valid.
 */
export function schemaErrors(root: Schema, definition: string, value: unknown): string[] {
  const errors: string[] = []
  const check = (schema: Schema, at: unknown, path: string): void => {
    for (const key of Object.keys(schema))
      if (!KNOWN.has(key)) throw new Error(`The schema check does not know "${key}"`)
    if (schema.$ref) {
      const name = schema.$ref.replace('#/$defs/', '')
      const target = root.$defs?.[name]
      if (!target) throw new Error(`No definition "${name}"`)
      check(target, at, path)
    }
    const actual = typeOf(at)
    if (schema.type) {
      const types = [schema.type].flat()
      if (!types.includes(actual) && !(actual === 'integer' && types.includes('number')))
        errors.push(`${path}: is ${actual}, not ${types.join(' or ')}`)
    }
    if (schema.enum && !schema.enum.includes(at)) errors.push(`${path}: is not in the enum`)
    if ('const' in schema && schema.const !== at) errors.push(`${path}: is not the const`)
    if (typeof at === 'string') {
      if (schema.pattern && !new RegExp(schema.pattern).test(at))
        errors.push(`${path}: does not match ${schema.pattern}`)
      if (schema.minLength !== undefined && at.length < schema.minLength)
        errors.push(`${path}: is too short`)
      if (schema.maxLength !== undefined && at.length > schema.maxLength)
        errors.push(`${path}: is too long`)
    }
    if (typeof at === 'number') {
      if (schema.minimum !== undefined && at < schema.minimum) errors.push(`${path}: is too small`)
      if (schema.maximum !== undefined && at > schema.maximum) errors.push(`${path}: is too large`)
    }
    if (actual === 'object') {
      const object = at as Record<string, unknown>
      for (const key of schema.required ?? [])
        if (!(key in object)) errors.push(`${path}: has no "${key}"`)
      for (const [key, inner] of Object.entries(object)) {
        const property = schema.properties?.[key]
        if (property) check(property, inner, `${path}.${key}`)
        else if (schema.additionalProperties === false)
          errors.push(`${path}: has an extra "${key}"`)
      }
    }
    if (Array.isArray(at) && schema.items)
      at.forEach((inner, i) => check(schema.items!, inner, `${path}[${i}]`))
    for (const part of schema.allOf ?? []) check(part, at, path)
    if (schema.anyOf) {
      const fits = schema.anyOf.some(
        option => schemaErrors({ ...option, $defs: root.$defs! }, '', at).length === 0,
      )
      if (!fits) errors.push(`${path}: fits no option of anyOf`)
    }
  }
  const start = definition ? root.$defs?.[definition] : root
  if (!start) throw new Error(`No definition "${definition}"`)
  // The root of an `anyOf` option carries `$defs` only for its references.
  const { $defs: _defs, ...top } = start
  check(definition ? start : top, value, '$')
  return errors
}
