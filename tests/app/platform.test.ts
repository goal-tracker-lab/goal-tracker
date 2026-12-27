import { describe, expect, it } from 'vitest'
import { needsHomeScreenHint } from '../../src/app/platform.ts'

const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
const ipadDesktopMode = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const android = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36'

describe('home screen hint', () => {
  it('is shown on an iPhone in the browser, where Safari and the Home Screen app keep separate data', () => {
    expect(needsHomeScreenHint({ userAgent: iphone, standalone: false, touchPoints: 5 })).toBe(true)
  })
  it('is not shown once the app runs from the Home Screen', () => {
    expect(needsHomeScreenHint({ userAgent: iphone, standalone: true, touchPoints: 5 })).toBe(false)
  })
  it('is shown on an iPad that asks for the desktop site (it reports as a Mac but has a touch screen)', () => {
    expect(needsHomeScreenHint({ userAgent: ipadDesktopMode, standalone: false, touchPoints: 5 })).toBe(true)
  })
  it('is not shown on a Mac or on other phones', () => {
    expect(needsHomeScreenHint({ userAgent: ipadDesktopMode, standalone: false, touchPoints: 0 })).toBe(false)
    expect(needsHomeScreenHint({ userAgent: android, standalone: false, touchPoints: 5 })).toBe(false)
  })
})
