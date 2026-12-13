import type { TOC } from '@ember/component/template-only'

import { number } from '../migrate.ts'

/** `soakHoursElapsed` as `Soak hours elapsed`. */
const words = (key: string) =>
  key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase()).replace(/ ./g, c => c.toLowerCase())

/** A value in one line. An object shows as `registered 3, ready 3`. */
function show(value: unknown): string {
  if (value === null || value === undefined) return 'Not known'
  if (value === true) return 'Yes'
  if (value === false) return 'No'
  if (typeof value === 'number') return number(value)
  if (Array.isArray(value)) return value.map(show).join(', ') || '–'
  if (typeof value === 'object')
    return (
      Object.entries(value)
        .map(([key, inner]) => `${words(key).toLowerCase()} ${show(inner)}`)
        .join(', ') || '–'
    )
  return String(value)
}

const rows = (facts: Record<string, unknown>) =>
  Object.entries(facts).map(([key, value]) => ({ key, label: words(key), value: show(value) }))

/** The facts that the gates read, as a list of keys and values. */
const MigrationFacts: TOC<{ Args: { facts: Record<string, unknown> } }> = <template>
  <div class="bd-card bd-card-padded">
    <dl class="bd-plan" data-test-facts>
      {{#each (rows @facts) as |row|}}
        <dt class="bd-muted">{{row.label}}</dt>
        <dd data-test-fact={{row.key}}>{{row.value}}</dd>
      {{/each}}
    </dl>
  </div>
</template>

export default MigrationFacts
