import { describe, expect, it } from 'vitest'
import { shouldDismiss } from '../../src/app/sheet.tsx'

describe('shouldDismiss', () => {
  it('closes after a long drag, however slow', () => {
    expect(shouldDismiss(111, 0.05)).toBe(true)
  })
  it('keeps a short, slow drag open and springs back', () => {
    expect(shouldDismiss(60, 0.2)).toBe(false)
  })
  it('closes after a short flick downward', () => {
    expect(shouldDismiss(40, 0.9)).toBe(true)
  })
  it('ignores a tiny quick twitch and an upward drag', () => {
    expect(shouldDismiss(10, 2)).toBe(false)
    expect(shouldDismiss(-80, -1)).toBe(false)
  })
})
