import { describe, expect, it } from 'vitest'
import { backupFileName, describeError, localDay, plural } from '../../src/app/format.ts'

describe('display helpers', () => {
  it('names a backup after the local day', () => {
    expect(backupFileName('2026-12-26')).toBe('goal-tracker-2026-12-26.json')
  })
  it('uses the local calendar day, not UTC, and pads months and days', () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
    expect(localDay(new Date(2026, 11, 26, 0, 1))).toBe('2026-12-26')
  })
  it('pluralises', () => {
    expect(plural(1, 'run')).toBe('1 run')
    expect(plural(0, 'run')).toBe('0 runs')
    expect(plural(2, 'goal')).toBe('2 goals')
    expect(plural(3, 'family', 'families')).toBe('3 families')
  })
  it('turns anything thrown into a sentence', () => {
    expect(describeError(new Error('Nope.'))).toBe('Nope.')
    expect(describeError('plain')).toBe('plain')
  })
})
