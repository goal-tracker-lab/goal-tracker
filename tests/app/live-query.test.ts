import { describe, expect, it } from 'vitest'
import { createLiveQuery } from '../../src/app/live-query.ts'

/** A store stand-in: notify() plays a change, and a scheduler the test steps by hand. */
function setup(load: () => Promise<number>) {
  let listener: (() => void) | undefined
  let queued: (() => void) | undefined
  const results: number[] = []
  const errors: unknown[] = []
  const live = createLiveQuery({
    subscribe: l => { listener = l; return () => { listener = undefined } },
    load,
    onResult: v => results.push(v),
    onError: e => errors.push(e),
    schedule: fn => { queued = fn },
  })
  return {
    live, results, errors,
    notify: () => listener?.(),
    subscribed: () => listener !== undefined,
    flush: async () => { const fn = queued; queued = undefined; fn?.(); await new Promise(r => setTimeout(r, 0)) },
    hasQueued: () => queued !== undefined,
  }
}

describe('live query', () => {
  it('loads once at the start', async () => {
    let n = 0
    const t = setup(async () => ++n)
    await t.live.start()
    expect(t.results).toEqual([1])
  })

  it('loads again after a change, once per batch of changes', async () => {
    let n = 0
    const t = setup(async () => ++n)
    await t.live.start()
    t.notify(); t.notify(); t.notify()
    expect(t.hasQueued()).toBe(true)
    await t.flush()
    expect(t.results).toEqual([1, 2])
  })

  it('follows changes from the moment it starts, including ones that arrive during the first load', async () => {
    let n = 0
    let release!: () => void
    const gate = () => new Promise<void>(r => { release = r })
    const t = setup(async () => { const mine = ++n; if (mine === 1) await gate(); return mine })
    const starting = t.live.start()
    expect(t.subscribed()).toBe(true)        // listening before the first answer is in
    t.notify()
    const flushing = t.flush()
    release()
    await starting
    await flushing
    expect(t.results.at(-1)).toBe(2)         // ends on the load that saw the change
  })

  it('delivers nothing from a load that finishes after dispose', async () => {
    let release!: () => void
    const gate = () => new Promise<void>(r => { release = r })
    const t = setup(async () => { await gate(); return 1 })
    const starting = t.live.start()
    t.live.dispose()
    release()
    await starting
    expect(t.results).toEqual([])
    expect(t.errors).toEqual([])
  })

  it('reports nothing from a load that fails after dispose', async () => {
    let fail!: () => void
    const gate = new Promise<void>((_, reject) => { fail = () => reject(new Error('late')) })
    const t = setup(async () => { await gate; return 1 })
    const starting = t.live.start()
    t.live.dispose()
    fail()
    await starting
    expect(t.errors).toEqual([])
  })

  it('loads again when a change arrives while a load is still running, so the screen never ends up stale', async () => {
    let n = 0
    let release!: () => void
    const gate = () => new Promise<void>(r => { release = r })
    const t = setup(async () => { const mine = ++n; if (mine === 2) await gate(); return mine })
    await t.live.start()
    t.notify()
    const flushing = t.flush()          // second load starts and waits on the gate
    await new Promise(r => setTimeout(r, 0))
    t.notify()                           // a change while it is running
    release()
    await flushing
    await t.flush()
    expect(t.results.at(-1)).toBe(3)
  })

  it('never shows an older load after a newer one', async () => {
    let n = 0
    const releases: (() => void)[] = []
    const t = setup(async () => { const mine = ++n; if (mine === 2) await new Promise<void>(r => releases.push(r)); return mine })
    await t.live.start()
    t.notify(); const slow = t.flush()
    await new Promise(r => setTimeout(r, 0))
    t.notify()
    releases[0]!()
    await slow; await t.flush()
    expect(t.results).toEqual([...t.results].sort((a, b) => a - b))
  })

  it('reports a failed load and recovers on the next change', async () => {
    let fail = true
    const t = setup(async () => { if (fail) throw new Error('boom'); return 7 })
    await t.live.start()
    expect(t.errors).toHaveLength(1)
    fail = false
    t.notify(); await t.flush()
    expect(t.results).toEqual([7])
  })

  it('stops listening and delivering after dispose', async () => {
    let n = 0
    const t = setup(async () => ++n)
    await t.live.start()
    t.live.dispose()
    expect(t.subscribed()).toBe(false)
    await t.live.refresh()
    expect(t.results).toEqual([1])
  })
})
