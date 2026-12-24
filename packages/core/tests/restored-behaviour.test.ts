import { describe, expect, it } from 'vitest'

import { captureErrors, checkPattern, observeAuditEntry } from '../src/index.js'
import type { CaptureRules, ObserveConfig, ObserveConfigChange } from '../src/index.js'

const config = {
  rules: {},
  events: null,
  experiments: [],
  issues: [],
  alerts: { rules: [], channels: [], active: {} },
  releases: [],
} as ObserveConfig
const audit = { actor: { id: 'joe' }, source: 'api' } as const
const entry = (change: unknown) =>
  observeAuditEntry('prod', config, change as ObserveConfigChange, audit, 1, 0)

describe('observeAuditEntry for a kind that the table does not own', () => {
  it.each(['nope', 'constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__'])(
    'gives an entry with no before for the kind %s',
    kind => {
      const change = JSON.parse(`{"kind":"${kind}","subject":"s"}`) as unknown
      const out = entry(change)
      expect(out.before).toBeNull()
      expect(out.after).toEqual({ subject: 's' })
      // The action is what a plain object gives for the name: a prototype member, or undefined.
      const plain: Record<string, unknown> = {}
      expect(out.action).toBe(plain[kind])
    },
  )

  it('reads an array kind as the old code did: no before, the subject as after', () => {
    const out = entry({ kind: ['rules'], rules: { redact: [] }, subject: 's' })
    expect(out.before).toBeNull()
    expect(out.after).toEqual({ subject: 's' })
    expect(out.action).toBe('observe.rules')
  })
})

describe('captureErrors with a value that is not an array', () => {
  const rules = (value: unknown, key: string) => ({ [key]: value }) as unknown as CaptureRules

  it('reads each character of a string', () => {
    expect(captureErrors(rules('error', 'console'))).toEqual([
      'e is not a console level',
      'r is not a console level',
      'r is not a console level',
      'o is not a console level',
      'r is not a console level',
    ])
  })

  it('reads the items of a Set', () => {
    expect(captureErrors(rules(new Set(['cookie']), 'headers'))).toEqual([
      'cookie is never recorded',
    ])
    expect(captureErrors(rules(new Set(['ftp://x']), 'networkAllow'))).toHaveLength(1)
  })
})

describe('checkPattern with a value that is not a text', () => {
  it('gives no error for a list of a name of Object.prototype', () => {
    expect(checkPattern(['constructor'] as unknown as string)).toEqual([])
    expect(checkPattern(['__proto__'] as unknown as string)).toEqual([])
  })
})
