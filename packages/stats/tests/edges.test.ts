import { describe, expect, it } from 'vitest'

import { chiSquareSurvival, sampleRatio, srm } from '../src/index.js'

describe('chiSquareSurvival', () => {
  // The values with 1 and 2 degrees of freedom have a closed form: erfc(sqrt(x / 2)) and
  // exp(-x / 2). x = 3 with 1 degree is on the side of the continued fraction, x = 2.9 is not.
  it.each([
    [1, 1, 0.31731050786291],
    [2.9, 1, 0.08857955257978],
    [3, 1, 0.08326451666355],
    [3.1, 1, 0.07829229414641],
    [1, 2, Math.exp(-0.5)],
    [12, 2, Math.exp(-6)],
  ])('is correct for x = %d and %d degrees of freedom', (x, k, expected) => {
    expect(chiSquareSurvival(x, k)).toBeCloseTo(expected, 12)
  })

  it('is 1 at 0 and below, and 0 at infinity', () => {
    expect(chiSquareSurvival(0, 1)).toBe(1)
    expect(chiSquareSurvival(-1, 1)).toBe(1)
    expect(chiSquareSurvival(Infinity, 1)).toBe(0)
  })
})

describe('srm', () => {
  it('has the statistic 0 with no exposures', () => {
    expect(srm([0, 0], [1, 1])).toEqual({ statistic: 0, p: 1 })
  })

  it('ignores an arm with the weight 0 and no exposures', () => {
    expect(srm([10, 10, 0], [1, 1, 0])).toEqual({ statistic: 0, p: 1 })
  })
})

describe('sampleRatio', () => {
  it('is no mismatch before the first exposure', () => {
    expect(sampleRatio({ control: 0, blue: 0 })).toEqual({ p: 1, mismatch: false })
  })

  it('is a mismatch when an arm with the weight 0 has exposures', () => {
    const counts = { control: 100, blue: 5 }
    expect(sampleRatio(counts, { control: 1, blue: 0 })).toEqual({ p: 0, mismatch: true })
  })

  it('is no mismatch with less than 2 variants', () => {
    expect(sampleRatio({ control: 5 })).toEqual({ p: 1, mismatch: false })
  })
})
