import type { TOC } from '@ember/component/template-only'
import type { Phase } from '@benchdog-ts/migrate'

import { FORWARD_PHASES, phaseLabel } from '../migrate.ts'

interface Step {
  phase: Phase
  label: string
  state: 'done' | 'current' | 'todo'
}

/** The 12 phases, and `rolled_back` at the end when the migration is there. */
function steps(phase: Phase, events: { toPhase: Phase }[]): Step[] {
  const rolledBack = phase === 'rolled_back'
  // The last forward phase of a migration that a person rolled back.
  const last = rolledBack
    ? (events.map(e => e.toPhase).findLast(p => p !== 'rolled_back') ?? 'planned')
    : phase
  const at = FORWARD_PHASES.indexOf(last as (typeof FORWARD_PHASES)[number])
  const track: Step[] = FORWARD_PHASES.map((p, i) => ({
    phase: p,
    label: phaseLabel(p),
    state: i < at || (rolledBack && i === at) ? 'done' : i === at ? 'current' : 'todo',
  }))
  if (rolledBack) track.push({ phase, label: phaseLabel(phase), state: 'current' })
  return track
}

const current = (step: Step) => (step.state === 'current' ? 'step' : undefined)

interface Signature {
  Args: { phase: Phase; status: string; events: { toPhase: Phase }[] }
}

/** The phase track of a migration: each phase in order, with the current phase marked. */
const MigrationPhaseTrack: TOC<Signature> = <template>
  <ol class="bd-phase-track" aria-label="Phases" data-test-phase-track>
    {{#each (steps @phase @events) as |step|}}
      <li
        class="bd-phase-step"
        data-state={{step.state}}
        data-status={{@status}}
        data-rolled-back={{if (isRolledBack step.phase) "true"}}
        aria-current={{current step}}
        data-test-phase-step={{step.phase}}
      >{{step.label}}</li>
    {{/each}}
  </ol>
</template>

function isRolledBack(phase: Phase): boolean {
  return phase === 'rolled_back'
}

export default MigrationPhaseTrack
