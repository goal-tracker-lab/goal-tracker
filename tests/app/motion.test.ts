import { afterEach, describe, expect, it, vi } from 'vitest'
import { navigate } from '../../src/app/motion.ts'

function fakeDocument(withTransitions: boolean) {
  const classes = new Set<string>()
  const doc: Record<string, unknown> = {
    documentElement: { dataset: {} as Record<string, string>, classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) } },
  }
  const seen: { during?: { vt: string | undefined; live: boolean } } = {}
  if (withTransitions) {
    doc.startViewTransition = (update: () => Promise<void>) => ({
      finished: (async () => {
        const root = doc.documentElement as { dataset: Record<string, string> }
        seen.during = { vt: root.dataset.vt, live: classes.has('vt-live') }
        await update()
      })(),
    })
  }
  vi.stubGlobal('document', doc)
  return { doc, classes, seen }
}

afterEach(() => vi.unstubAllGlobals())

describe('navigate', () => {
  it('just runs the update when the browser has no view transitions', async () => {
    fakeDocument(false)
    const update = vi.fn()
    await navigate('push', update)
    expect(update).toHaveBeenCalledOnce()
  })

  it('marks the page while the transition runs and cleans up afterwards', async () => {
    const { doc, classes, seen } = fakeDocument(true)
    const update = vi.fn()
    await navigate('tab-forward', update)
    expect(update).toHaveBeenCalledOnce()
    expect(seen.during).toEqual({ vt: 'tab-forward', live: true })
    expect((doc.documentElement as { dataset: Record<string, string> }).dataset.vt).toBeUndefined()
    expect(classes.has('vt-live')).toBe(false)
  })

  it('still cleans up when the transition is skipped', async () => {
    const { doc, classes } = fakeDocument(true)
    doc.startViewTransition = () => ({ finished: Promise.reject(new Error('skipped')) })
    await navigate('pop', () => {})
    expect(classes.has('vt-live')).toBe(false)
  })
})
