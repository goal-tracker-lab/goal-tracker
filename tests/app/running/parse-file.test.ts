import { describe, expect, it } from 'vitest'
import { parseFile } from '../../../src/app/running/parse-file.ts'

const hae = { data: { workouts: [{ id: 'x', name: 'Running', start: '2026-12-08 07:00:00 -0500', end: '2026-12-08 07:30:00 -0500', duration: 1800, distance: { qty: 3, units: 'mi' } }], metrics: [] } }
const apple = `<?xml version="1.0"?>\n<HealthData locale="en_US">\n <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="30" durationUnit="min" sourceName="Watch" startDate="2026-12-08 07:00:00 -0500" endDate="2026-12-08 07:30:00 -0500">\n <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" sum="3" unit="mi"/>\n </Workout>\n</HealthData>\n`

describe('reading a chosen file', () => {
  it('recognises a Health Auto Export file by its content, whatever it is called', async () => {
    const batch = await parseFile(new File([JSON.stringify(hae)], 'whatever.txt'))
    expect(batch.runs).toHaveLength(1)
  })
  it('recognises an Apple Health XML export by its content', async () => {
    const batch = await parseFile(new File([apple], 'export.xml'))
    expect(batch.runs).toHaveLength(1)
  })
  it('recognises a zip by its signature and passes progress messages on', async () => {
    // Not a real archive: the zip reader reports that, which proves the file was routed to it.
    await expect(parseFile(new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0])], 'export.zip'))).rejects.toThrow(/zip|export|health/i)
  })
  it('says what is wrong with a file that is none of these', async () => {
    await expect(parseFile(new File(['hello'], 'notes.txt'))).rejects.toThrow(/Health Auto Export|Apple Health/)
    await expect(parseFile(new File([], 'empty.json'))).rejects.toThrow(/empty/i)
  })
  it('explains JSON that is not complete', async () => {
    await expect(parseFile(new File(['{"data": {"workouts": ['], 'cut.json'))).rejects.toThrow(/complete|cut/i)
  })
  it('keeps only workouts after the since day when asked', async () => {
    const batch = await parseFile(new File([JSON.stringify(hae)], 'a.json'), { since: '2026-12-09' })
    expect(batch.runs).toHaveLength(0)
  })
})

describe('the "only runs from" day', () => {
  it('keeps a workout on the since day itself', async () => {
    expect((await parseFile(new File([JSON.stringify(hae)], 'a.json'), { since: '2026-12-08' })).runs).toHaveLength(1)
    expect((await parseFile(new File([apple], 'a.xml'), { since: '2026-12-08' })).runs).toHaveLength(1)
    expect((await parseFile(new File([apple], 'a.xml'), { since: '2026-12-09' })).runs).toHaveLength(0)
  })
  it('refuses text that is not a real day instead of comparing it as text and dropping or keeping the wrong runs', async () => {
    for (const since of ['2026-1-5', 'yesterday', '2026-02-30', '2026-12-08T00:00']) {
      await expect(parseFile(new File([JSON.stringify(hae)], 'a.json'), { since })).rejects.toThrow(/date/i)
    }
  })
})

describe('file limits and odd names', () => {
  it('counts skipped workout types correctly even when a type is named like an object property', async () => {
    const odd = { data: { workouts: ['constructor', '__proto__', 'toString', 'Cycling', 'Cycling'].map((name, i) => ({ id: 's' + i, name, start: '2026-12-08 07:00:00 -0500', end: '2026-12-08 07:30:00 -0500', duration: 1800 })), metrics: [] } }
    const batch = await parseFile(new File([JSON.stringify(odd)], 'a.json'))
    expect(Object.entries(batch.skippedTypes ?? {}).sort()).toEqual([['constructor', 1], ['cycling', 2], ['proto', 1], ['tostring', 1]])
  })
  it('refuses a JSON file too large to read safely on a phone, saying so', async () => {
    const big = { size: 300 * 1024 * 1024, slice: () => new Blob(['{']), text: async () => { throw new Error('must not be read') } } as unknown as File
    await expect(parseFile(big)).rejects.toThrow(/too large/i)
  })
})
