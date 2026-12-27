import { describe, expect, it } from 'vitest'
import { bpm, kcal, localDay, miles, nonnegative, timestamp, validDay } from '../../src/running/parse.ts'

describe('timestamp', () => {
  it('reads the Apple and Health Auto Export spellings of the same moment', () => {
    const iso = Date.parse('2026-12-01T12:00:00Z')
    expect(timestamp('2026-12-01 07:00:00 -0500')).toBe(iso)
    expect(timestamp('2026-12-01T07:00:00-05:00')).toBe(iso)
    expect(timestamp('2026-12-01T12:00:00Z')).toBe(iso)
    expect(timestamp('2026-12-01 12:00:00.250 +0000')).toBe(iso + 250)
  })
  it('refuses text that is not a full timestamp or not a real date', () => {
    expect(timestamp('2026-12-01')).toBeUndefined()
    expect(timestamp('2026-02-30 07:00:00 -0500')).toBeUndefined()
    expect(timestamp('2026-12-01 07:00:00')).toBeUndefined() // no zone: ambiguous
    expect(timestamp(12)).toBeUndefined()
  })
})

describe('localDay', () => {
  it('is the calendar day as written, not the UTC day', () => {
    expect(localDay('2026-12-01 23:30:00 -0500')).toBe('2026-12-01')
    expect(localDay('2026-12-01T23:30:00-05:00')).toBe('2026-12-01')
  })
})

describe('numbers and units', () => {
  it('accepts only real heart rates', () => {
    expect(bpm('150')).toBe(150)
    expect(bpm(19)).toBeUndefined()
    expect(bpm(271)).toBeUndefined()
    expect(bpm('x')).toBeUndefined()
  })
  it('rejects negatives and blanks', () => {
    expect(nonnegative(-1)).toBeUndefined()
    expect(nonnegative(' ')).toBeUndefined()
    expect(nonnegative('0')).toBe(0)
  })
  it('converts distance to miles and energy to kcal', () => {
    expect(miles(1, 'km')).toBeCloseTo(0.621371, 5)
    expect(miles(1609.344, 'm')).toBeCloseTo(1, 6)
    expect(miles(3, 'parsec')).toBeUndefined()
    expect(kcal(4.184, 'kJ')).toBeCloseTo(1, 6)
    expect(kcal(100, 'Cal')).toBe(100)
    expect(kcal(100, 'J')).toBeUndefined()
  })
  it('validates calendar days', () => {
    expect(validDay('2026-02-28')).toBe(true)
    expect(validDay('2026-02-29')).toBe(false)
    expect(validDay('2026-2-1')).toBe(false)
  })
})
