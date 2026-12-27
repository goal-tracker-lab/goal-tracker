import { describe, expect, it } from 'vitest'
import { createDomain } from '../../src/domain.ts'
import { createIdFactory } from '../../src/ids.ts'
import { goalProgress } from '../../src/progress.ts'
import { parseApple } from '../../src/running/apple.ts'
import { loadRunObservations, runMetrics } from '../../src/running/goals.ts'
import { parseHae } from '../../src/running/hae.ts'
import { importBatch, readRun } from '../../src/running/import.ts'
import { setOverlay } from '../../src/running/overlay.ts'
import type { Store } from '../../src/store.ts'

const settings = { maxHr: 189, restingHr: 59, planStart: '2026-12-01' }
const stamp = (seconds: number) => new Date(Date.parse('2026-12-01T12:00:00Z') + seconds * 1000).toISOString().replace('T', ' ').replace('.000Z', ' +0000')

const appleXml = (() => {
  const hr = Array.from({ length: 361 }, (_, i) =>
    ` <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="Apple Watch" unit="count/min" startDate="${stamp(i * 5)}" endDate="${stamp(i * 5)}" value="${i < 180 ? 150 : 156}"/>\n`).join('')
  const rec = ` <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="Apple Watch" unit="count/min" startDate="${stamp(1860)}" endDate="${stamp(1860)}" value="130"/>\n`
  const rhr = ` <Record type="HKQuantityTypeIdentifierRestingHeartRate" sourceName="Apple Watch" unit="count/min" startDate="${stamp(-86_400)}" endDate="${stamp(-86_400)}" value="52"/>\n`
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE HealthData [\n<!ELEMENT HealthData (Record|Workout)*>\n]>\n<HealthData locale="en_US">\n${rhr}${hr}${rec}` +
    ` <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="30" durationUnit="min" sourceName="Apple Watch" startDate="${stamp(0)}" endDate="${stamp(1800)}">\n` +
    `  <MetadataEntry key="HKIndoorWorkout" value="1"/>\n` +
    `  <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" sum="3.1" unit="mi"/>\n </Workout>\n</HealthData>\n`
})()

const haeJson = {
  data: {
    workouts: [{
      id: 'E2E-1', name: 'Indoor Run', start: '2026-12-08 07:00:00 -0500', end: '2026-12-08 07:30:00 -0500', duration: 1800,
      distance: { qty: 3.2, units: 'mi' }, isIndoor: true,
      heartRateData: Array.from({ length: 30 }, (_, i) => ({
        date: new Date(Date.parse('2026-12-08T12:00:00Z') + i * 60_000).toISOString().replace('T', ' ').replace('.000Z', ' +0000'), Avg: 148, units: 'count/min',
      })),
    }],
    metrics: [],
  },
}

/**
 * From a file to a goal's progress: parse, import into a Store, derive metrics. Run against every Store, with
 * the zip built by the caller so that each platform decompresses with its own DecompressionStream.
 */
export function runImportersSuite(name: string, makeStore: () => Promise<Store>, zipBlob: (xml: string) => Promise<Blob>) {
  describe(`Importers end to end: ${name}`, () => {
    const domainOver = (store: Store) => createDomain({ store, ids: createIdFactory(new Uint8Array(32).fill(6)) })

    it('reads an Apple Health zip, stores the run, and reports steady heart rate and drift for it', async () => {
      const domain = domainOver(await makeStore())
      const batch = await parseApple(await zipBlob(appleXml))
      expect(batch.runs).toHaveLength(1)
      expect(batch.restingDays).toHaveLength(1)
      expect(await importBatch(domain, batch, settings)).toMatchObject({ added: 1, restingDays: 1 })
      const run = (await domain.observations.list('running')).find(o => o.kind === 'run')!
      await setOverlay(domain, run.id, { mph: 6, incline: 1, steadyFrom: 300, steadyTo: 1500 })
      const read = (await readRun(domain, run.id))!
      expect(read.facts.hr).toHaveLength(361)
      expect(read.facts.recovery).toEqual([{ t: 60, bpm: 130 }])
      const observations = await loadRunObservations(domain, settings)
      const steady = goalProgress({ id: 'g', domain: 'running', title: 't', metricKey: 'run.steadyAvgHr', direction: 'decrease', target: 140, unit: 'bpm', startDay: '2026-12-01', endDay: null, status: 'active' }, observations, runMetrics)
      expect(steady).toMatchObject({ state: 'in-progress', points: 1 })
      expect((steady as { latest: number }).latest).toBeCloseTo(153, 0)
      expect(goalProgress({ id: 'g', domain: 'running', title: 't', metricKey: 'run.miles', direction: 'increase', target: 6, unit: 'mi', startDay: '2026-12-01', endDay: null, status: 'active' }, observations, runMetrics))
        .toMatchObject({ latest: 3.1 })
    })

    it('reads a Health Auto Export file and stores it with its per-minute heart rate', async () => {
      const domain = domainOver(await makeStore())
      const batch = parseHae(haeJson)
      expect(await importBatch(domain, batch, settings)).toMatchObject({ added: 1 })
      const run = (await domain.observations.list('running'))[0]!
      const read = (await readRun(domain, run.id))!
      expect(read.facts.minuteBuckets).toBe(true)
      expect(read.facts.hr).toHaveLength(30)
      expect(read.payload).toMatchObject({ indoor: true, origin: 'hae' })
      expect(read.payload.avg).toBeCloseTo(148, 5)
    })
  })
}
