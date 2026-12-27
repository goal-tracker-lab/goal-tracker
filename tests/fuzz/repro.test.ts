/**
 * Minimal deterministic reproductions of what the fuzz suites found. Each test asserts the intended behaviour,
 * so a failing test here is an open defect (or a documented limit, see the comment on each).
 */
import { describe, expect, it } from 'vitest'
import { sha256 } from '@noble/hashes/sha2.js'
import { createDomain } from '../../src/domain.ts'
import { createIdFactory } from '../../src/ids.ts'
import { MemoryStore } from '../../src/memory-store.ts'
import { importBatch, readRun } from '../../src/running/import.ts'
import { finalizeRun, type RunRecord } from '../../src/running/batch.ts'
import { parseHae } from '../../src/running/hae.ts'
import { parseApple } from '../../src/running/apple.ts'
import { exportSnapshot, importSnapshot, parseSnapshot, serializeSnapshot } from '../../src/backup/snapshot.ts'
import { canonical, secret } from './kit.ts'

const settings = { maxHr: 190, restingHr: 55, planStart: '2026-12-01' }
function devices() {
  let time = 1_000_000
  let n = 0
  const make = (node: string) => {
    const store = new MemoryStore(node, () => time)
    return { store, domain: createDomain({ store, ids: createIdFactory(secret), newId: () => canonical(node, ++n) }, { chunkSize: 16 }) }
  }
  return { A: make('a'), B: make('b'), pause: (ms: number) => { time += ms } }
}
/** Delivers only the writes `from` made with stamps at or after `sinceMs` (a sync that was cut off part-way, out of order). */
const deliverOnlyNewerThan = (into: MemoryStore, from: MemoryStore, sinceMs: number) => {
  const tables = (from as unknown as { tables: Map<string, Map<string, Map<string, { stamp: { ms: number } }>>> }).tables
  const subset = new MemoryStore('p', () => 0)
  const mine = (subset as unknown as { tables: Map<string, Map<string, Map<string, unknown>>> }).tables
  for (const [t, rows] of tables) for (const [id, cells] of rows) for (const [c, cell] of cells) {
    if (cell.stamp.ms < sinceMs) continue
    if (!mine.has(t)) mine.set(t, new Map())
    if (!mine.get(t)!.has(id)) mine.get(t)!.set(id, new Map())
    mine.get(t)!.get(id)!.set(c, cell)
  }
  into.mergeFrom(subset)
}
const run = (over: Partial<RunRecord>): RunRecord => ({
  sourceKey: 'hae:r1', origin: 'hae', start: Date.parse('2026-12-01T12:00:00Z'), end: Date.parse('2026-12-01T12:10:00Z'), day: '2026-12-01', seconds: 600,
  traces: { hr: [], recovery: [] }, ...over,
})

describe('repro: out-of-order (interrupted) sync leaves a live row without its creating columns', () => {
  it('ObservationsList_RowWithOnlySeriesColumnsArrived_DoesNotThrow', async () => {
    const { A, B, pause } = devices()
    const id = await A.domain.observations.import({ domain: 'running', kind: 'run', sourceKey: 'hae:x', occurredAt: '2026-12-01T12:00:00Z', day: '2026-12-01', source: 'hae', payload: { origin: 'hae' } })
    pause(10)
    await A.domain.observations.setSeries(id, new Uint8Array(8))
    deliverOnlyNewerThan(B.store, A.store, 1_000_010) // the chunk + count/digest messages arrive, the import message has not yet
    await expect(B.domain.observations.list()).resolves.toBeDefined() // actually SyntaxError from JSON.parse(undefined)
  })
  it('GoalsList_RowWithOnlyAnUpdateArrived_DoesNotThrow', async () => {
    const { A, B, pause } = devices()
    const goal = await A.domain.goals.create({ domain: 'running', title: 'g', metricKey: 'run.miles', direction: 'increase', target: 1, unit: 'mi', startDay: '2026-12-01' })
    pause(10)
    await A.domain.goals.update(goal, { title: 'renamed' })
    await B.domain.goals.create({ domain: 'running', title: 'local', metricKey: 'run.miles', direction: 'increase', target: 1, unit: 'mi', startDay: '2026-12-02' })
    deliverOnlyNewerThan(B.store, A.store, 1_000_010)
    await expect(B.domain.goals.list()).resolves.toBeDefined() // actually TypeError: startDay undefined .localeCompare
  })
})

describe('documented limit: restoring a backup on a device that has not synced yet', () => {
  // A restore writes with the time of the restore (Evolu cannot take a past time), so on a device that has not yet
  // synced, the file's older values beat newer edits made elsewhere. The restore screen says so.
  it('RestoreOldBackupInMissingMode_ThenSync_RestoredValuesCountAsMadeNow', async () => {
    const { A, B, pause } = devices()
    const goal = await A.domain.goals.create({ domain: 'running', title: 'Old title', metricKey: 'run.miles', direction: 'increase', target: 5, unit: 'mi', startDay: '2026-12-01' })
    const backup = serializeSnapshot(await exportSnapshot(A.store))
    pause(60_000)
    await A.domain.goals.update(goal, { title: 'New title' })
    pause(60_000)
    await importSnapshot(B.store, parseSnapshot(backup))
    A.store.mergeFrom(B.store); B.store.mergeFrom(A.store)
    expect((await A.domain.goals.get(goal))?.title).toBe('Old title')
  })
  it('RestoreOldBackupAfterSyncing_KeepsNewerEdits', async () => {
    const { A, B, pause } = devices()
    const goal = await A.domain.goals.create({ domain: 'running', title: 'Old title', metricKey: 'run.miles', direction: 'increase', target: 5, unit: 'mi', startDay: '2026-12-01' })
    const backup = serializeSnapshot(await exportSnapshot(A.store))
    pause(60_000)
    await A.domain.goals.update(goal, { title: 'New title' })
    A.store.mergeFrom(B.store); B.store.mergeFrom(A.store)   // the device syncs first, as the screen advises
    pause(60_000)
    await importSnapshot(B.store, parseSnapshot(backup))
    A.store.mergeFrom(B.store); B.store.mergeFrom(A.store)
    expect((await A.domain.goals.get(goal))?.title).toBe('New title')
  })
})

describe('repro: importBatch average heart rate', () => {
  const secondTrace = [{ t: 0, bpm: 100 }, { t: 10, bpm: 100 }, { t: 50, bpm: 200 }, { t: 60, bpm: 200 }]
  it('ReimportCoarserMinuteTrace_KeepsFinerTrace_AvgDescribesKeptTrace', async () => {
    const { A } = devices()
    await importBatch(A.domain, { runs: [run({ traces: { hr: secondTrace, recovery: [] } })], restingDays: [], ignored: 0 }, settings)
    await importBatch(A.domain, { runs: [run({ minuteBuckets: true, traces: { hr: [{ t: 0, bpm: 120 }], recovery: [] } })], restingDays: [], ignored: 0 }, settings)
    const stored = (await readRun(A.domain, A.domain.observations.idFor('running', 'hae:r1')))!
    expect(stored.facts.hr).toEqual(secondTrace) // finer trace kept: correct
    expect(stored.payload.minuteBuckets).toBeUndefined()
    expect(stored.payload.avg).toBe(finalizeRun(run({ traces: { hr: secondTrace, recovery: [] } })).avg) // 150; actually 116.67 (75 s gap rule)
  })
  it('ReimportSparserTraceWithNoCoveredSpan_DropsStaleAvg', async () => {
    const { A } = devices()
    await importBatch(A.domain, { runs: [run({ traces: { hr: secondTrace, recovery: [] } })], restingDays: [], ignored: 0 }, settings)
    const sparse = [0, 100, 200, 300, 400].map(t => ({ t, bpm: 150 })) // longer, so it replaces the old trace, but no gap <= 25 s
    await importBatch(A.domain, { runs: [run({ traces: { hr: sparse, recovery: [] } })], restingDays: [], ignored: 0 }, settings)
    const stored = (await readRun(A.domain, A.domain.observations.idFor('running', 'hae:r1')))!
    expect(stored.facts.hr).toEqual(sparse)
    expect(stored.payload.avg).toBeUndefined() // actually 150 from the replaced trace
  })
})

describe('repro: parsers produce non-finite numbers from extreme inputs', () => {
  const START = '2026-12-01 07:00:00 -0500'
  it('ParseHae_TinyDurationWithOneStepBucket_CadenceIsFinite', () => {
    const batch = parseHae({ data: { workouts: [{ id: 'w', name: 'Running', start: START, end: '2026-12-01 07:30:00 -0500', duration: 1e-320,
      stepCount: [{ date: START, qty: 100, units: 'count' }] }] } })
    expect(Number.isFinite(batch.runs[0]!.cadence ?? 0)).toBe(true) // actually Infinity
  })
  it('ParseHae_HugeDistance_MilesIsFinite', () => {
    const batch = parseHae({ data: { workouts: [{ id: 'w', name: 'Running', start: START, end: '2026-12-01 07:30:00 -0500', duration: 1800, distance: { qty: 1e308, units: 'mi' } }] } })
    expect(Number.isFinite(batch.runs[0]!.miles ?? 0)).toBe(true) // actually Infinity
  })
  it('ParseApple_TinyDurationWithSteps_CadenceIsFinite', async () => {
    const xml = `<HealthData><Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="1e-320" durationUnit="s" startDate="${START}" endDate="2026-12-01 07:30:00 -0500">` +
      `<WorkoutStatistics type="HKQuantityTypeIdentifierStepCount" sum="100" unit="count"/></Workout></HealthData>`
    const batch = await parseApple(new Blob([xml]))
    expect(Number.isFinite(batch.runs[0]!.cadence ?? 0)).toBe(true) // actually Infinity
  })
})

describe('repro: questionable snapshot edges', () => {
  it('GoalWithNonFiniteTarget_IsRefusedByTheDomain_SoNoUnrestorableSnapshotCanBeMade', async () => {
    const { A } = devices()
    const input = { domain: 'running', title: 'g', metricKey: 'run.miles', direction: 'increase' as const, unit: 'mi', startDay: '2026-12-01' }
    await expect(A.domain.goals.create({ ...input, target: Infinity })).rejects.toThrow(/finite/)
    await expect(A.domain.goals.create({ ...input, target: Number.NaN })).rejects.toThrow(/finite/)
    const id = await A.domain.goals.create({ ...input, target: 5 })
    await expect(A.domain.goals.update(id, { target: -Infinity })).rejects.toThrow(/finite/)
    expect((await A.domain.goals.get(id))?.target).toBe(5)
  })
  it('Import_SchemaValidButDomainInvalidPayload_IsRejected', async () => {
    const { A, B } = devices()
    await A.domain.observations.import({ domain: 'running', kind: 'run', sourceKey: 'k', occurredAt: '2026-12-01T12:00:00Z', day: '2026-12-01', source: 'hae', payload: {} })
    const snapshot = structuredClone(await exportSnapshot(A.store))
    snapshot.tables.observation![0]!.columns.payload = 'not json'
    snapshot.checksum = Array.from(sha256(new TextEncoder().encode(JSON.stringify(snapshot.tables))), b => b.toString(16).padStart(2, '0')).join('')
    const accepted = await importSnapshot(B.store, parseSnapshot(serializeSnapshot(snapshot))).then(() => true, () => false)
    const listOk = await B.domain.observations.list().then(() => true, () => false)
    expect(!accepted || listOk).toBe(true) // actually accepted, and every observations.list() then throws
  })
})
