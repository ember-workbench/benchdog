// Writes src/compiler/plan-schema.ts from spec/schema/migrate/plan.schema.json.
import { readFileSync, writeFileSync } from 'node:fs'

const schema = JSON.parse(
  readFileSync(new URL('../../../spec/schema/migrate/plan.schema.json', import.meta.url), 'utf8'),
)
writeFileSync(
  new URL('../src/compiler/plan-schema.ts', import.meta.url),
  '// A copy of spec/schema/migrate/plan.schema.json. A test fails when it is old.\n' +
    '// To write it again: node packages/migrate/scripts/copy-schema.mjs\n' +
    `export const PLAN_SCHEMA = ${JSON.stringify(schema, null, 2)} as const\n`,
)
