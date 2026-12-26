import { canonicalJson } from './audit.js'
import { asciiLower, encoder } from './text.js'
import type { CaptureRules } from './capture.js'
import type { Json } from './types.js'

/** A redaction rule (OBSERVE.md section 4.1). It has one of `keys`, `detect` and `pattern`. */
export type RedactRule = { id: string; action: 'drop' | 'mask' | 'hash' } & (
  | { keys: string[]; detect?: never; pattern?: never }
  | { detect: Detector[]; keys?: never; pattern?: never }
  | { pattern: string; keys?: never; detect?: never }
)

/** The Observe rules in the client payload (OBSERVE.md section 7). */
export interface ObserveRules {
  salt?: string
  redact?: RedactRule[]
  unmask?: string[]
  /** The consent mode and version (OBSERVE.md section 3.3). */
  consent?: { mode: 'opt-in' | 'opt-out'; version: string; policyUrl?: string }
  /** What a session replay records besides the DOM (OBSERVE.md section 5.3). */
  capture?: CaptureRules
}

/** The text that `mask` puts in place of a value or a match. */
export const MASK = '[REDACTED]'

/** The value detectors of OBSERVE.md section 4.3, in the order that they run. */
export const DETECTORS = {
  email: '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,}',
  jwt: '(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]+\\.eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]*',
  api_key:
    '(?<![A-Za-z0-9_-])(?:(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|sk-[A-Za-z0-9_-]{20,})(?![A-Za-z0-9_-])',
  card: '(?<![0-9])[0-9](?:[ -]?[0-9]){12,18}(?![0-9])',
  ipv6: '(?<![0-9A-Za-z:])(?:(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,7}:|(?:[0-9A-Fa-f]{1,4}:){1,6}:[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,5}(?::[0-9A-Fa-f]{1,4}){1,2}|(?:[0-9A-Fa-f]{1,4}:){1,4}(?::[0-9A-Fa-f]{1,4}){1,3}|(?:[0-9A-Fa-f]{1,4}:){1,3}(?::[0-9A-Fa-f]{1,4}){1,4}|(?:[0-9A-Fa-f]{1,4}:){1,2}(?::[0-9A-Fa-f]{1,4}){1,5}|[0-9A-Fa-f]{1,4}:(?::[0-9A-Fa-f]{1,4}){1,6})(?![0-9A-Za-z:])',
  ipv4: '(?<![0-9.])(?:(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(?![0-9]|\\.[0-9])',
  phone:
    '(?<![0-9A-Za-z+])(?:(?:\\+[0-9]{1,3}[ .-]?)?(?:\\([0-9]{1,4}\\)[ .-]?|[0-9]{1,4}[ .-])[0-9]{2,4}[ .-][0-9]{3,4}|\\+[0-9]{7,15})(?![0-9A-Za-z])',
} as const

/** The name of a value detector. */
export type Detector = keyof typeof DETECTORS

/** The Luhn check on the digits of a card match. */
function luhn(text: string): boolean {
  const digits = text.replace(/[ -]/g, '')
  let sum = 0
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i])
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2
    sum += d
  }
  return sum % 10 === 0
}

/** HMAC-SHA256 of the text with the salt as the key, in lowercase hex (OBSERVE.md 4.2). */
async function hmac(salt: string, text: string): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(salt),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await globalThis.crypto.subtle.sign('HMAC', key, encoder.encode(text))
  return Array.from(new Uint8Array(signature), b => b.toString(16).padStart(2, '0')).join('')
}

const DROP = Symbol('drop')

/**
 * Redacts a JSON object of attributes (OBSERVE.md section 4.5). It returns a new object. The
 * result is a promise, because the Web Crypto HMAC is async.
 */
export async function redact<T extends Record<string, unknown>>(
  attributes: T,
  rules: ObserveRules,
): Promise<Record<string, Json>> {
  const list = rules.redact ?? []
  if (list.some(r => r.action === 'hash') && !rules.salt) {
    throw new Error('A redaction rule set with a hash rule needs a salt')
  }
  const hash = (text: string) => hmac(rules.salt ?? '', text)
  const keyRules = list
    .filter(r => r.keys)
    .map(r => ({ action: r.action, keys: r.keys!.map(asciiLower) }))
  const valueRules = list
    .filter(r => !r.keys)
    .map(r => ({
      action: r.action,
      patterns: r.pattern
        ? [{ re: new RegExp(r.pattern, 'gu'), luhn: false }]
        : (Object.keys(DETECTORS) as Detector[])
            .filter(name => r.detect!.includes(name))
            .map(name => ({ re: new RegExp(DETECTORS[name], 'gu'), luhn: name === 'card' })),
    }))

  const keyRule = (key: string) => {
    const lower = asciiLower(key)
    return keyRules.find(r => r.keys.some(k => lower === k || lower.endsWith(`.${k}`)))
  }

  const text = async (value: string): Promise<string | typeof DROP> => {
    let current = value
    for (const rule of valueRules) {
      for (const { re, luhn: check } of rule.patterns) {
        const matches = [...current.matchAll(re)].filter(m => !check || luhn(m[0]))
        if (matches.length === 0) continue
        if (rule.action === 'drop') return DROP
        let out = ''
        let at = 0
        for (const m of matches) {
          out += current.slice(at, m.index) + (rule.action === 'mask' ? MASK : await hash(m[0]))
          at = m.index + m[0].length
        }
        current = out + current.slice(at)
      }
    }
    return current
  }

  const walk = async (value: unknown): Promise<Json | typeof DROP> => {
    if (typeof value === 'string') return text(value)
    if (Array.isArray(value)) {
      const items = await Promise.all(value.map(walk))
      return items.filter((v): v is Json => v !== DROP)
    }
    if (value !== null && typeof value === 'object') return object(value)
    return value as Json
  }

  const object = async (value: object): Promise<Record<string, Json>> => {
    const out: Record<string, Json> = {}
    for (const [key, v] of Object.entries(value)) {
      const rule = keyRule(key)
      if (rule?.action === 'drop') continue
      if (rule) {
        out[key] =
          rule.action === 'mask' ? MASK : await hash(typeof v === 'string' ? v : canonicalJson(v))
        continue
      }
      const next = await walk(v)
      if (next !== DROP) out[key] = next
    }
    return out
  }

  return object(attributes)
}
