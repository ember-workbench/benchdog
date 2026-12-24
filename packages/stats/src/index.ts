/** The result of {@link msprt} (OBSERVE.md section 10.1). */
export interface MsprtResult {
  /** The treatment mean minus the control mean. */
  effect: number
  /** The variance of the effect. */
  variance: number
  /** The always-valid p-value of this look. */
  p: number
  /** The always-valid interval of the effect, at the level `1 - alpha`. */
  interval: [number, number]
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length

/** The sample variance (with `n - 1`). */
function sampleVariance(xs: number[]): number {
  const m = mean(xs)
  return xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1)
}

/**
 * The mixture sequential probability ratio test for the difference of two means, with a normal
 * mixture of variance `tau2` (OBSERVE.md section 10.1). Each arm needs 2 values or more.
 */
export function msprt(
  control: number[],
  treatment: number[],
  options: { tau2: number; alpha: number },
): MsprtResult {
  if (control.length < 2 || treatment.length < 2) {
    throw new RangeError('Each arm needs 2 values or more')
  }
  const { tau2, alpha } = options
  const effect = mean(treatment) - mean(control)
  const variance =
    sampleVariance(treatment) / treatment.length + sampleVariance(control) / control.length
  if (variance === 0) {
    // All values are equal in each arm: the effect is exact.
    return { effect, variance, p: effect === 0 ? 1 : 0, interval: [effect, effect] }
  }
  const lambda =
    Math.sqrt(variance / (variance + tau2)) *
    Math.exp((tau2 * effect * effect) / (2 * variance * (variance + tau2)))
  const half = Math.sqrt(
    ((variance * (variance + tau2)) / tau2) *
      (Math.log((variance + tau2) / variance) - 2 * Math.log(alpha)),
  )
  return { effect, variance, p: Math.min(1, 1 / lambda), interval: [effect - half, effect + half] }
}

/** The result of {@link cuped} (OBSERVE.md section 10.2). */
export interface CupedResult {
  theta: number
  /** The adjusted value of each unit, in the order of the input. */
  adjusted: number[]
}

/** CUPED: removes the part of `y` that the pre-exposure value `x` explains. */
export function cuped(units: { y: number; x: number }[]): CupedResult {
  const my = mean(units.map(u => u.y))
  const mx = mean(units.map(u => u.x))
  let vx = 0
  let cov = 0
  for (const { x, y } of units) {
    vx += (x - mx) ** 2
    cov += (x - mx) * (y - my)
  }
  const theta = vx === 0 ? 0 : cov / vx
  return { theta, adjusted: units.map(({ x, y }) => y - theta * (x - mx)) }
}

/** The result of {@link srm} (OBSERVE.md section 10.3). */
export interface SrmResult {
  statistic: number
  p: number
}

/** Pearson's chi-square test of the exposure counts against the planned weights. */
export function srm(counts: number[], weights: number[]): SrmResult {
  const total = counts.reduce((a, b) => a + b, 0)
  const sum = weights.reduce((a, b) => a + b, 0)
  let statistic = 0
  counts.forEach((count, i) => {
    const expected = (total * weights[i]!) / sum
    // An arm that expects nothing and has nothing is correct: 0 / 0 is not a number.
    if (expected === 0 && count === 0) return
    statistic += (count - expected) ** 2 / expected
  })
  return { statistic, p: chiSquareSurvival(statistic, counts.length - 1) }
}

/** A p-value below this is a sample ratio mismatch. */
export const SRM_THRESHOLD = 0.001

/** `P(X > x)` for a chi-square variable with `k` degrees of freedom. */
export function chiSquareSurvival(x: number, k: number): number {
  if (x <= 0) return 1
  if (x === Infinity) return 0
  return upperGamma(k / 2, x / 2)
}

const lnGamma = (z: number): number => {
  // Lanczos approximation (g = 7, n = 9).
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ]
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z)
  const zz = z - 1
  let a = c[0]!
  const t = zz + 7.5
  for (let i = 1; i < 9; i++) a += c[i]! / (zz + i)
  return 0.5 * Math.log(2 * Math.PI) + (zz + 0.5) * Math.log(t) - t + Math.log(a)
}

/** The series for P(a, x), without its front factor. */
function lowerGammaSeries(a: number, x: number): number {
  let sum = 1 / a
  let term = sum
  for (let n = 1; n < 1000; n++) {
    term *= x / (a + n)
    sum += term
    if (Math.abs(term) < Math.abs(sum) * 1e-17) break
  }
  return sum
}

const TINY = 1e-300
const awayFromZero = (n: number): number => (Math.abs(n) < TINY ? TINY : n)

/** The continued fraction for Q(a, x) (Lentz), without its front factor. */
function upperGammaFraction(a: number, x: number): number {
  let b = x + 1 - a
  let c = 1 / TINY
  let d = 1 / b
  let h = d
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a)
    b += 2
    d = 1 / awayFromZero(an * d + b)
    c = awayFromZero(b + an / c)
    const delta = d * c
    h *= delta
    if (Math.abs(delta - 1) < 1e-17) break
  }
  return h
}

/** The regularized upper incomplete gamma function Q(a, x). */
function upperGamma(a: number, x: number): number {
  const front = Math.exp(-x + a * Math.log(x) - lnGamma(a))
  return x < a + 1 ? 1 - lowerGammaSeries(a, x) * front : front * upperGammaFraction(a, x)
}

/** One unit of an experiment: its variation, the metric after the exposure, and before it. */
export interface Unit {
  variant: string
  value: number
  pre: number
}

/** The comparison of one treatment with the control, for one metric. */
export interface Comparison {
  variant: string
  control: { n: number; mean: number }
  treatment: { n: number; mean: number }
  /** `false` when an arm has less than 2 units: the other fields are then 0. */
  ready: boolean
  /** The CUPED-adjusted effect (treatment minus control). */
  effect: number
  interval: [number, number]
  p: number
  significant: boolean
  /** Significant, and in the bad direction of the metric. */
  harmful: boolean
}

const arm = (units: Unit[]) => ({
  n: units.length,
  mean: units.length ? mean(units.map(u => u.value)) : 0,
})

/**
 * Compares each treatment with the control for one metric: CUPED on the units of the two arms,
 * then the mSPRT (OBSERVE.md section 10).
 */
export function analyzeMetric(input: {
  control: string
  treatments: string[]
  units: Unit[]
  tau2: number
  alpha: number
  direction: 'increase' | 'decrease'
}): Comparison[] {
  const control = input.units.filter(u => u.variant === input.control)
  return input.treatments.map(variant => {
    const treatment = input.units.filter(u => u.variant === variant)
    const base = { variant, control: arm(control), treatment: arm(treatment) }
    if (control.length < 2 || treatment.length < 2) {
      return {
        ...base,
        ready: false,
        effect: 0,
        interval: [0, 0],
        p: 1,
        significant: false,
        harmful: false,
      }
    }
    const both = [...control, ...treatment]
    const { adjusted } = cuped(both.map(u => ({ y: u.value, x: u.pre })))
    const result = msprt(adjusted.slice(0, control.length), adjusted.slice(control.length), {
      tau2: input.tau2,
      alpha: input.alpha,
    })
    const significant = result.p < input.alpha
    const harmful =
      significant &&
      (input.direction === 'increase' ? result.interval[1] < 0 : result.interval[0] > 0)
    return { ...base, ready: true, ...result, significant, harmful }
  })
}

/** The sample ratio check of the exposure counts. Default weights: equal. */
export function sampleRatio(
  counts: Record<string, number>,
  weights?: Record<string, number>,
): { p: number; mismatch: boolean } {
  const variants = Object.keys(counts)
  if (variants.length < 2) return { p: 1, mismatch: false }
  const result = srm(
    variants.map(v => counts[v]!),
    variants.map(v => weights?.[v] ?? 1),
  )
  return { p: result.p, mismatch: result.p < SRM_THRESHOLD }
}
