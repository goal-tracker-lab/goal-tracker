import { describe, expect, it } from 'vitest'
import { createDomain } from '../../../src/domain.ts'
import { createIdFactory } from '../../../src/ids.ts'
import { createMemoryPair } from '../../../src/memory-store.ts'
import { parseHae } from '../../../src/running/hae.ts'
import { importBatch } from '../../../src/running/import.ts'
import { runMetrics } from '../../../src/running/goals.ts'
import { logManualRun, setOverlay } from '../../../src/running/overlay.ts'
import { mergeCandidates, loadRunList, loadSettings, saveSettings } from '../../../src/app/running/model.ts'
import { metricInfo, recoveryText, steadyReasonText, suggestSteadyWindow, zoneRows } from '../../../src/app/running/format.ts'

const settings = { maxHr: 189, restingHr: 59, planStart: '2026-12-01' }
const make = () => {
  const { a } = createMemoryPair()
  let n = 0
  return createDomain({ store: a, ids: createIdFactory(new Uint8Array(32).fill(9)), newId: () => `n${++n}`.padEnd(21, '_') + 'A' })
}

/** One 30-minute treadmill run; `active` is the active time the source reports (less than 1800 means pauses). */
const hae = (id: string, day: string, extra: Record<string, unknown> = {}, active = 1800) => ({
  data: {
    workouts: [{
      id, name: 'Indoor Run', start: `${day} 07:00:00 +0000`, end: `${day} 07:30:00 +0000`, duration: active,
      distance: { qty: 3, units: 'mi' }, isIndoor: true,
      heartRateData: Array.from({ length: 31 }, (_, i) => ({
        date: new Date(Date.parse(`${day}T07:00:00Z`) + i * 60_000).toISOString().replace('T', ' ').replace('.000Z', ' +0000'), Avg: 150, units: 'count/min',
      })),
      ...extra,
    }],
    metrics: [],
  },
})
const importRun = async (domain: ReturnType<typeof make>, payload: unknown) => importBatch(domain, parseHae(payload), settings)
const manual = (domain: ReturnType<typeof make>, key: string, day: string) =>
  logManualRun(domain, { key, day, seconds: 1800, overlay: { mph: 6, incline: 1 } })
const rows = (domain: ReturnType<typeof make>) => loadRunList(domain, settings)

describe('merge candidates', () => {
  it('offers an imported run the hand logs of the same and the neighbouring day, same day first', async () => {
    const d = make()
    await importRun(d, hae('r1', '2026-12-20'))
    const next = await manual(d, 'next', '2026-12-21')
    const same = await manual(d, 'same', '2026-12-20')
    await manual(d, 'far', '2026-12-25')
    const list = await rows(d)
    const run = list.find(r => r.origin === 'hae')!
    expect(mergeCandidates(list, run).map(r => r.id)).toEqual([same, next])
  })
  it('offers a hand log the imported runs of the same and the neighbouring day', async () => {
    const d = make()
    await importRun(d, hae('r1', '2026-12-19'))
    await importRun(d, hae('r2', '2026-12-23'))
    const log = await manual(d, 'log', '2026-12-20')
    const list = await rows(d)
    const candidates = mergeCandidates(list, list.find(r => r.id === log)!)
    expect(candidates.map(r => r.day)).toEqual(['2026-12-19'])
  })
  it('does not pair two hand logs or two imports', async () => {
    const d = make()
    await importRun(d, hae('r1', '2026-12-20'))
    await importRun(d, hae('r2', '2026-12-20'))
    await manual(d, 'a', '2026-12-20')
    await manual(d, 'b', '2026-12-20')
    const list = await rows(d)
    for (const row of list) expect(mergeCandidates(list, row).every(o => (o.origin === 'manual') !== (row.origin === 'manual'))).toBe(true)
  })
})

describe('why a steady window gave no numbers', () => {
  const withWindow = async (active: number, from: number, to: number) => {
    const d = make()
    await importRun(d, hae('r1', '2026-12-20', {}, active))
    const [run] = await rows(d)
    await setOverlay(d, run!.id, { mph: 6, incline: 1, steadyFrom: from, steadyTo: to })
    return (await rows(d))[0]!
  }
  it('says nothing when no window was entered, and shows numbers when it works', async () => {
    const d = make()
    await importRun(d, hae('r1', '2026-12-20'))
    expect((await rows(d))[0]!.steadyNote).toBeUndefined()
    const ok = await withWindow(1800, 300, 1500)
    expect(ok.steady).toBeDefined()
    expect(ok.steadyNote).toBeUndefined()
  })
  it('explains that pauses made the clock and the heart-rate trace disagree', async () => {
    const row = await withWindow(1740, 300, 1500)
    expect(row.steady).toBeUndefined()
    expect(row.steadyNote).toMatch(/60 s of pauses/)
  })
  it('asks for speed and incline when a window was entered without them, and stays quiet when no window was', async () => {
    const d = make()
    await importRun(d, hae('r1', '2026-12-20'))
    const [run] = await rows(d)
    await setOverlay(d, run!.id, { steadyFrom: 300, steadyTo: 1500 })
    expect((await rows(d))[0]!.steadyNote).toBe('Enter speed and incline to calculate drift and efficiency.')
    await setOverlay(d, run!.id, { mph: 6 })
    expect((await rows(d))[0]!.steadyNote).toMatch(/speed and incline/)
    await setOverlay(d, run!.id, { incline: 1 })
    expect((await rows(d))[0]!.steadyNote).toBeUndefined()
    await setOverlay(d, run!.id, { steadyFrom: undefined, steadyTo: undefined, incline: undefined })
    expect((await rows(d))[0]!.steadyNote).toBeUndefined()
    expect(steadyReasonText({ state: 'unavailable', reason: 'missing-inputs' })).toMatch(/speed and incline/)
  })
  it('explains a window that is too short', async () => {
    const row = await withWindow(1800, 300, 500)
    expect(row.steadyNote).toMatch(/at least 10 minutes/)
  })
})

describe('cadence', () => {
  it('is on the run row, a goal can track it, and it is higher-is-better in steps per minute', async () => {
    const d = make()
    await importRun(d, hae('r1', '2026-12-20', { stepCadence: { qty: 158, units: 'count/min' } }))
    expect((await rows(d))[0]!.cadence).toBe(158)
    expect(runMetrics['run.cadence']).toBeDefined()
    expect(metricInfo('run.cadence')).toMatchObject({ unit: 'spm', better: 'increase', label: expect.stringMatching(/cadence/i) })
  })
})

describe('zones and recovery on a run', () => {
  /** Heart rate every 10 s, offset by 5 s so it is not per-minute data; recovery readings at 1 and 2 minutes after the end. */
  const detailed = (id: string, bpmAt: (t: number) => number) => hae(id, '2026-12-20', {
    heartRateData: Array.from({ length: 180 }, (_, i) => ({
      date: new Date(Date.parse('2026-12-20T07:00:05Z') + i * 10_000).toISOString().replace('T', ' ').replace('.000Z', ' +0000'), Avg: bpmAt(5 + i * 10), units: 'count/min',
    })),
    heartRateRecovery: [
      { date: '2026-12-20 07:31:00 +0000', Avg: 140, units: 'count/min' },
      { date: '2026-12-20 07:32:00 +0000', Avg: 125, units: 'count/min' },
    ],
  })
  it('gives the row the time in each zone with the cut-offs the run was judged by', async () => {
    const d = make()
    await importRun(d, detailed('r1', t => (t < 600 ? 130 : 155)))
    const row = (await rows(d))[0]!
    expect(row.zones!.bounds).toEqual([137, 150, 163, 176])
    const [z1, , z3] = row.zones!.values
    expect(z1).toBeGreaterThan(590)
    expect(z3).toBeGreaterThan(1150)
    expect(row.zones!.values.reduce((a, b) => a + b, 0) + row.zones!.unclassified).toBeCloseTo(1800, 0)
  })
  it('has no zones for a run without heart-rate data', async () => {
    const d = make()
    const id = await manual(d, 'm', '2026-12-20')
    expect((await rows(d)).find(r => r.id === id)!.zones).toBeUndefined()
  })
  it('gives the heart-rate drop after one and two minutes', async () => {
    const d = make()
    await importRun(d, detailed('r1', () => 160))
    const row = (await rows(d))[0]!
    expect([row.recovery1, row.recovery2]).toEqual([20, 35])
  })
  it('turns zones into rows a person can read, without relying on colour', () => {
    const out = zoneRows({ values: [600, 1200, 0, 0, 0], bounds: [137, 150, 163, 176], unclassified: 0 })!
    expect(out.map(r => [r.zone, r.percent, r.range])).toEqual([
      [1, 33, 'under 137'], [2, 67, '137–149'], [3, 0, '150–162'], [4, 0, '163–175'], [5, 0, '176+'],
    ])
    expect(out[0]!.seconds).toBe(600)
    expect(zoneRows({ values: [0, 0, 0, 0, 0], bounds: [137, 150, 163, 176], unclassified: 1800 })).toBeUndefined()
  })
  it('says recovery in words, and nothing when there is none', () => {
    expect(recoveryText(20, 35)).toBe('down 20 bpm after 1 min, down 35 after 2 min')
    expect(recoveryText(20, undefined)).toBe('down 20 bpm after 1 min')
    expect(recoveryText(undefined, 35)).toBe('down 35 bpm after 2 min')
    expect(recoveryText(undefined, undefined)).toBeUndefined()
    expect(recoveryText(-3, 5)).toBe('up 3 bpm after 1 min, down 5 after 2 min')
  })
})

describe('manual zone cut-offs', () => {
  const today = '2026-12-26'
  it('are saved, kept when other settings change, and cleared with null', async () => {
    const d = make()
    await saveSettings(d, { manual: [120, 140, 160, 175] })
    expect((await loadSettings(d, today)).manual).toEqual([120, 140, 160, 175])
    await saveSettings(d, { maxHr: 190 })
    expect((await loadSettings(d, today)).manual).toEqual([120, 140, 160, 175])
    await saveSettings(d, { manual: null })
    expect((await loadSettings(d, today)).manual).toBeUndefined()
  })
  it('must be four whole bpm values, rising, in a believable range; nothing is written otherwise', async () => {
    const d = make()
    for (const bad of [[120, 140, 160], [120, 140, 160, 160], [140, 120, 160, 175], [120.5, 140, 160, 175], [10, 140, 160, 175], [120, 140, 160, 300], [120, 140, 160, NaN]]) {
      await expect(saveSettings(d, { manual: bad as never, maxHr: 177 })).rejects.toThrow(/cut-?offs?/i)
    }
    const saved = await loadSettings(d, today)
    expect(saved.manual).toBeUndefined()
    expect(saved.maxHr).toBe(189)
  })
  it('ignore a stored value that is not four rising numbers (a synced junk value must not break zones)', async () => {
    const d = make()
    for (const junk of [[1, 'x', 3, 4], 'abc', [5, 4, 3, 2], { a: 1 }, [1, 2, 3]]) {
      await d.settings.set('manual', junk)
      expect((await loadSettings(d, today)).manual).toBeUndefined()
    }
  })
  it('decide the zones of runs imported afterwards', async () => {
    const d = make()
    await saveSettings(d, { manual: [120, 140, 160, 175] })
    await importBatch(d, parseHae(hae('r1', '2026-12-20')), await loadSettings(d, today))
    expect((await rows(d))[0]!.zones!.bounds).toEqual([120, 140, 160, 175])
  })
})

describe('suggested steady window', () => {
  it('starts after a five-minute warm-up and ends a minute before the run does, in minutes', () => {
    expect(suggestSteadyWindow(1800)).toEqual({ from: 5, to: 29 })
    expect(suggestSteadyWindow(3600)).toEqual({ from: 5, to: 59 })
    expect(suggestSteadyWindow(1830)).toEqual({ from: 5, to: 29 })
  })
  it('offers nothing when the run is too short for a ten-minute window', () => {
    expect(suggestSteadyWindow(960)).toEqual({ from: 5, to: 15 })
    expect(suggestSteadyWindow(959)).toBeUndefined()
    expect(suggestSteadyWindow(0)).toBeUndefined()
    expect(suggestSteadyWindow(Number.NaN)).toBeUndefined()
  })
  it('gives a window the metrics accept', async () => {
    const d = make()
    await importRun(d, hae('r1', '2026-12-20'))
    const [run] = await rows(d)
    const w = suggestSteadyWindow(run!.elapsed)!
    await setOverlay(d, run!.id, { mph: 6, incline: 1, steadyFrom: w.from * 60, steadyTo: w.to * 60 })
    expect((await rows(d))[0]!.steady).toBeDefined()
  })
})
