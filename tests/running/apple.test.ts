import { describe, expect, it } from 'vitest'
import { parseApple } from '../../src/running/apple.ts'
import { makeZip } from './zip-helper.ts'

// Shaped like Apple Health's export.xml: an inline DTD, Records (heart rate is top level) and Workouts.
const header = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE HealthData [
<!-- HealthKit Export Version: 13 -->
<!ELEMENT HealthData (ExportDate,Me,(Record|Correlation|Workout|ActivitySummary)*)>
<!ATTLIST HealthData locale CDATA #REQUIRED>
<!ELEMENT Workout ((MetadataEntry|WorkoutEvent|WorkoutStatistics|WorkoutRoute|WorkoutActivity)*)>
<!ATTLIST Workout workoutActivityType CDATA #REQUIRED duration CDATA #IMPLIED>
]>
<HealthData locale="en_US">
 <ExportDate value="2026-12-02 08:00:00 -0500"/>
 <Me HKCharacteristicTypeIdentifierDateOfBirth="" HKCharacteristicTypeIdentifierBiologicalSex="HKBiologicalSexNotSet"/>
`
const wrap = (body: string) => `${header}${body}</HealthData>\n`
const stamp = (offsetSeconds: number) => {
  const t = new Date(Date.parse('2026-12-01T12:00:00Z') + offsetSeconds * 1000)
  return t.toISOString().replace('T', ' ').replace('.000Z', ' +0000')
}
const START = '2026-12-01 07:00:00 -0500'
const END = '2026-12-01 07:30:00 -0500'
const startMs = Date.parse('2026-12-01T12:00:00Z')

const workout = (attrs: Record<string, string> = {}, children = '') => {
  const a = {
    workoutActivityType: 'HKWorkoutActivityTypeRunning', duration: '30', durationUnit: 'min', totalDistance: '3', totalDistanceUnit: 'mi',
    totalEnergyBurned: '300', totalEnergyBurnedUnit: 'kcal', sourceName: 'Apple Watch', startDate: START, endDate: END, creationDate: END, ...attrs,
  }
  const text = Object.entries(a).map(([k, v]) => `${k}="${v}"`).join(' ')
  return ` <Workout ${text}>\n${children} </Workout>\n`
}
const hrRecord = (t: number, value: number, source = 'Apple Watch', unit = 'count/min') =>
  ` <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="${source}" unit="${unit}" startDate="${stamp(t)}" endDate="${stamp(t)}" value="${value}"/>\n`
const stat = (type: string, attrs: string) => `  <WorkoutStatistics type="HKQuantityTypeIdentifier${type}" startDate="${START}" endDate="${END}" ${attrs}/>\n`
const parse = (xml: string, since = '') => parseApple(new Blob([xml]), since)

describe('parseApple: workouts', () => {
  it('reads a run with its statistics, indoor flag and cadence', async () => {
    const children = `  <MetadataEntry key="HKIndoorWorkout" value="1"/>\n` +
      stat('DistanceWalkingRunning', 'sum="4.8" unit="km"') + stat('ActiveEnergyBurned', 'sum="418.4" unit="kJ"') +
      stat('HeartRate', 'average="148.5" minimum="95" maximum="171" unit="count/min"') + stat('StepCount', 'sum="5100" unit="count"')
    const batch = await parse(wrap(workout({}, children)))
    expect(batch.ignored).toBe(0)
    expect(batch.runs).toHaveLength(1)
    const r = batch.runs[0]!
    expect(r).toMatchObject({ origin: 'apple', start: startMs, end: startMs + 1800_000, day: '2026-12-01', seconds: 1800, indoor: true, avg: 148.5, max: 171 })
    expect(r.sourceKey).toBe(`apple:${startMs}:${startMs + 1800_000}:Apple%20Watch`)
    expect(r.miles).toBeCloseTo(2.982582, 5)
    expect(r.energy).toBeCloseTo(100, 6)
    expect(r.cadence).toBeCloseTo((5100 * 60) / 1800, 6)
  })
  it('works from the workout attributes alone when statistics are absent (they are deprecated in newer iOS)', async () => {
    const r = (await parse(wrap(workout()))).runs[0]!
    expect(r.miles).toBe(3)
    expect(r.energy).toBe(300)
    expect(r.cadence).toBeUndefined()
    expect(r.indoor).toBeUndefined()
  })
  it('understands duration units', async () => {
    expect((await parse(wrap(workout({ duration: '1500', durationUnit: 's' })))).runs[0]!.seconds).toBe(1500)
    expect((await parse(wrap(workout({ duration: '0.5', durationUnit: 'hr' })))).runs[0]!.seconds).toBe(1800)
  })
  it('takes active time from the pause and resume events when the duration is missing', async () => {
    const events = `  <WorkoutEvent type="HKWorkoutEventTypePause" date="${stamp(600)}"/>\n  <WorkoutEvent type="HKWorkoutEventTypeResume" date="${stamp(660)}"/>\n` +
      `  <WorkoutEvent type="HKWorkoutEventTypeMotionPaused" date="${stamp(900)}"/>\n  <WorkoutEvent type="HKWorkoutEventTypeMotionResumed" date="${stamp(930)}"/>\n`
    const r = (await parse(wrap(workout({ duration: '', durationUnit: '' }, events)))).runs[0]!
    expect(r.seconds).toBe(1800 - 60 - 30)
  })
  it('counts overlapping manual and automatic pauses once', async () => {
    const events = [['Pause', 600], ['MotionPaused', 610], ['MotionResumed', 620], ['Resume', 700]]
      .map(([type, at]) => `  <WorkoutEvent type="HKWorkoutEventType${type}" date="${stamp(at as number)}"/>\n`).join('')
    expect((await parse(wrap(workout({ duration: '' }, events)))).runs[0]!.seconds).toBe(1700)
  })
  it('counts a pause that was never resumed as lasting until the end', async () => {
    const events = `  <WorkoutEvent type="HKWorkoutEventTypePause" date="${stamp(1500)}"/>\n`
    expect((await parse(wrap(workout({ duration: '' }, events)))).runs[0]!.seconds).toBe(1500)
  })
  it('measures cadence over active time, not wall-clock time', async () => {
    const r = (await parse(wrap(workout({ duration: '25' }, stat('StepCount', 'sum="4000" unit="count"'))))).runs[0]!
    expect(r.cadence).toBeCloseTo((4000 * 60) / 1500, 6)
  })
  it('measures cadence over the pause-adjusted time when the duration is missing', async () => {
    const children = stat('StepCount', 'sum="4000" unit="count"') + `  <WorkoutEvent type="HKWorkoutEventTypePause" date="${stamp(600)}"/>\n  <WorkoutEvent type="HKWorkoutEventTypeResume" date="${stamp(900)}"/>\n`
    const r = (await parse(wrap(workout({ duration: '' }, children)))).runs[0]!
    expect(r.seconds).toBe(1500)
    expect(r.cadence).toBeCloseTo((4000 * 60) / 1500, 6)
  })
  it('falls back to wall-clock time when the duration is missing and nothing was paused', async () => {
    expect((await parse(wrap(workout({ duration: '' })))).runs[0]!.seconds).toBe(1800)
  })
  it('lists other activity types as skipped instead of dropping them silently', async () => {
    const batch = await parse(wrap(workout({ workoutActivityType: 'HKWorkoutActivityTypeCycling' }) + workout({ workoutActivityType: 'HKWorkoutActivityTypeWalking' })))
    expect(batch.runs).toEqual([])
    expect(batch.skippedTypes).toEqual({ cycling: 1, walking: 1 })
  })
  it('counts as ignored a run with impossible times, and respects the since day', async () => {
    const bad = workout({ endDate: START }) + workout({ startDate: 'later', endDate: END }) + workout({ startDate: '2026-12-01 07:00:00 -0500', endDate: '2026-12-04 07:30:00 -0500' })
    expect(await parse(wrap(bad))).toMatchObject({ runs: [], ignored: 3 })
    expect(await parse(wrap(workout()), '2026-12-02')).toMatchObject({ runs: [], ignored: 1 })
  })
  it('keeps one run when the file lists it twice', async () => {
    expect((await parse(wrap(workout() + workout()))).runs).toHaveLength(1)
  })
})

describe('parseApple: heart rate', () => {
  it('puts readings during the run in the trace and the next five minutes in recovery, in seconds', async () => {
    const records = [-30, 0, 5, 1795, 1800, 1860, 1920, 2100, 2101].map(t => hrRecord(t, 140 + (t > 1800 ? -20 : 0))).join('')
    const r = (await parse(wrap(records + workout()))).runs[0]!
    expect(r.traces.hr.map(p => p.t)).toEqual([0, 5, 1795, 1800])
    expect(r.traces.recovery.map(p => p.t)).toEqual([60, 120, 300])
    expect(r.traces.recovery[0]!.bpm).toBe(120)
  })
  it('finds readings whether they come before or after the workout in the file', async () => {
    const before = await parse(wrap(hrRecord(10, 150) + workout()))
    const after = await parse(wrap(workout() + hrRecord(10, 150)))
    expect(before.runs[0]!.traces.hr).toEqual([{ t: 10, bpm: 150 }])
    expect(after.runs[0]!.traces.hr).toEqual([{ t: 10, bpm: 150 }])
  })
  it('prefers the readings of the run’s own source when the phone also recorded some', async () => {
    const records = hrRecord(10, 150, 'Apple Watch') + hrRecord(10, 99, 'iPhone') + hrRecord(20, 99, 'iPhone')
    expect(((await parse(wrap(records + workout()))).runs[0]!.traces.hr)).toEqual([{ t: 10, bpm: 150 }])
  })
  it('keeps a complete workout trace when the named source only recorded recovery', async () => {
    const hr = Array.from({ length: 361 }, (_, i) => hrRecord(i * 5, 145, 'Watch workout sensor'))
    const records = hr.reverse().join('') + hrRecord(1860, 127)
    const run = (await parse(wrap(records + workout()))).runs[0]!
    expect(run.traces.hr).toHaveLength(361)
    expect(run.traces.hr.at(-1)).toEqual({ t: 1800, bpm: 145 })
    expect(run.traces.recovery).toEqual([{ t: 60, bpm: 127 }])
  })
  it('retains recovery from the named source when no source has workout readings', async () => {
    const records = hrRecord(1850, 101, 'Phone') + hrRecord(1860, 127)
    const run = (await parse(wrap(records + workout()))).runs[0]!
    expect(run.traces).toEqual({ hr: [], recovery: [{ t: 60, bpm: 127 }] })
  })
  it('chooses workout time covered over the number of clustered readings', async () => {
    const partial = Array.from({ length: 401 }, (_, i) => hrRecord(i, 130))
    const complete = Array.from({ length: 181 }, (_, i) => hrRecord(i * 10, 145, 'Workout sensor'))
    const run = (await parse(wrap(partial.join('') + complete.join('') + workout()))).runs[0]!
    expect(run.traces.hr).toHaveLength(181)
    expect(run.traces.hr.at(-1)).toEqual({ t: 1800, bpm: 145 })
  })
  it('uses the only source that has readings when it is not the workout’s own (third-party apps)', async () => {
    const records = hrRecord(10, 150, 'Strava') + hrRecord(20, 152, 'Strava')
    expect(((await parse(wrap(records + workout({ sourceName: 'Runna' }))).then(b => b.runs[0]!.traces.hr)))).toEqual([{ t: 10, bpm: 150 }, { t: 20, bpm: 152 }])
  })
  it('ignores readings in a unit that is not beats per minute or outside plausible values', async () => {
    const records = hrRecord(10, 150, 'Apple Watch', 'kg') + hrRecord(20, 15) + hrRecord(30, 300) + hrRecord(40, 155)
    expect((await parse(wrap(records + workout()))).runs[0]!.traces.hr).toEqual([{ t: 40, bpm: 155 }])
  })
  it('does not count the next run’s readings as recovery from this one', async () => {
    const second = workout({ startDate: stamp(1900), endDate: stamp(3700) })
    const records = hrRecord(1860, 100) + hrRecord(1920, 170)
    const batch = await parse(wrap(records + workout() + second))
    expect(batch.runs[0]!.traces.recovery).toEqual([{ t: 60, bpm: 100 }])
    expect(batch.runs[1]!.traces.hr).toEqual([{ t: 20, bpm: 170 }])
  })
  it('gives a reading taken exactly as the next run starts to that run, not to the previous one’s recovery', async () => {
    const second = workout({ startDate: stamp(1900), endDate: stamp(3700) })
    const batch = await parse(wrap(hrRecord(1900, 155) + workout() + second))
    expect(batch.runs[0]!.traces.recovery).toEqual([])
    expect(batch.runs[1]!.traces.hr).toEqual([{ t: 0, bpm: 155 }])
  })
  it('picks the source with the most readings when the run’s own source has none', async () => {
    const records = hrRecord(10, 150, 'Strava') + hrRecord(20, 99, 'Phone') + hrRecord(30, 99, 'Phone') + hrRecord(40, 99, 'Phone')
    const r = (await parse(wrap(records + workout({ sourceName: 'Runna' })))).runs[0]!
    expect(r.traces.hr.map(p => p.bpm)).toEqual([99, 99, 99])
  })
  it('gives each of two back-to-back runs its own readings', async () => {
    const second = workout({ startDate: '2026-12-01 08:00:00 -0500', endDate: '2026-12-01 08:30:00 -0500' })
    const records = hrRecord(10, 150) + hrRecord(3610, 160)
    const batch = await parse(wrap(records + workout() + second))
    expect(batch.runs.map(r => r.traces.hr.map(p => p.bpm))).toEqual([[150], [160]])
  })
})

describe('parseApple: resting heart rate', () => {
  const rhr = (t: number, v: number) => ` <Record type="HKQuantityTypeIdentifierRestingHeartRate" sourceName="Apple Watch" unit="count/min" startDate="${stamp(t)}" endDate="${stamp(t)}" value="${v}"/>\n`
  it('keeps the newest reading of each day and respects since', async () => {
    const batch = await parse(wrap(rhr(0, 52) + rhr(3600, 55) + rhr(-86_400, 50)), '2026-11-30')
    expect(batch.restingDays).toEqual([
      { day: '2026-11-30', rhr: 50, t: startMs - 86_400_000 },
      { day: '2026-12-01', rhr: 55, t: startMs + 3_600_000 },
    ].filter(d => d.day >= '2026-11-30'))
    expect((await parse(wrap(rhr(0, 52)), '2026-12-02')).restingDays).toEqual([])
  })
})

describe('parseApple: files', () => {
  it('refuses a file that is not an Apple Health export, and a truncated one', async () => {
    await expect(parse('<Other><Workout/></Other>')).rejects.toThrow(/not an Apple Health/)
    await expect(parse(wrap(workout()).slice(0, -40))).rejects.toThrow()
  })
  it('reads the export from inside a zip', async () => {
    const zip = makeZip([{ name: 'apple_health_export/export.xml', data: wrap(hrRecord(10, 150) + workout()) }, { name: 'apple_health_export/export_cda.xml', data: '<x/>' }])
    const batch = await parseApple(new Blob([zip as BlobPart]))
    expect(batch.runs[0]!.traces.hr).toEqual([{ t: 10, bpm: 150 }])
  })
  it('reports progress', async () => {
    const messages: string[] = []
    await parseApple(new Blob([wrap(hrRecord(10, 150) + workout())]), '', m => messages.push(m))
    expect(messages).toEqual(['Reading workouts', 'Matching heart-rate readings by time and source'])
  })
})

describe('parseApple: cadence from step records', () => {
  const steps = (from: number, to: number, value: number, source = 'Apple Watch', unit = 'count') =>
    ` <Record type="HKQuantityTypeIdentifierStepCount" sourceName="${source}" unit="${unit}" startDate="${stamp(from)}" endDate="${stamp(to)}" value="${value}"/>\n`
  /** Six five-minute samples spanning the 30-minute run. */
  const covering = (value: number, source = 'Apple Watch') => Array.from({ length: 6 }, (_, i) => steps(i * 300, (i + 1) * 300, value, source)).join('')
  const cadenceOf = async (body: string, attrs: Record<string, string> = {}, children = '') => (await parse(wrap(workout(attrs, children) + body))).runs[0]!.cadence

  it('adds up the step samples inside the run when the workout carries no step statistic', async () => {
    expect(await cadenceOf(covering(850))).toBeCloseTo((5100 * 60) / 1800, 6)
  })
  it('counts only the share of a sample that lies inside the run', async () => {
    // Half of the first (before-run) sample and half of the last (after-run) sample, plus 5 inside samples.
    const body = steps(-150, 150, 600) + Array.from({ length: 5 }, (_, i) => steps(150 + i * 300, 450 + i * 300, 600)).join('') + steps(1650, 1950, 600)
    // 300 + 5*600 + 300 = 3600 steps over 1800 s.
    expect(await cadenceOf(body)).toBeCloseTo((3600 * 60) / 1800, 6)
  })
  it('uses the workout\'s own source and never adds a second source on top (watch and phone both count steps)', async () => {
    expect(await cadenceOf(covering(850) + covering(900, 'iPhone'))).toBeCloseTo((5100 * 60) / 1800, 6)
  })
  it('falls back to the best-covered source when the workout\'s own source recorded no steps', async () => {
    expect(await cadenceOf(covering(900, 'iPhone'))).toBeCloseTo((5400 * 60) / 1800, 6)
  })
  it('gives no cadence when the samples cover too little of the run', async () => {
    expect(await cadenceOf(steps(0, 300, 850) + steps(300, 600, 850))).toBeUndefined()
  })
  it('counts repeated step records once for both cadence and coverage', async () => {
    expect(await cadenceOf(covering(850).repeat(2))).toBeCloseTo(170)
    expect(await cadenceOf(steps(0, 300, 850).repeat(6))).toBeUndefined()
  })
  it('rejects conflicting counts for the same interval and falls back to an unambiguous source', async () => {
    const conflicting = covering(850) + steps(0, 300, 900)
    expect(await cadenceOf(conflicting)).toBeUndefined()
    expect(await cadenceOf(conflicting + covering(900, 'iPhone'))).toBeCloseTo(180)
  })
  it('rejects partially overlapping intervals even if the records are out of order', async () => {
    expect(await cadenceOf(steps(120, 480, 850) + covering(850))).toBeUndefined()
  })
  it('keeps the workout statistic when there is one', async () => {
    expect(await cadenceOf(covering(850), {}, stat('StepCount', 'sum="4800" unit="count"'))).toBeCloseTo((4800 * 60) / 1800, 6)
  })
  it('ignores very long samples (a day total spread over the run would be wrong), other units and other types', async () => {
    expect(await cadenceOf(steps(-3600, 7200, 20000))).toBeUndefined()
    expect(await cadenceOf(covering(850).replaceAll('unit="count"', 'unit="km"'))).toBeUndefined()
    expect(await cadenceOf(covering(850).replaceAll('StepCount', 'FlightsClimbed'))).toBeUndefined()
  })
  it('measures over active time like the statistic does', async () => {
    expect(await cadenceOf(covering(850), { duration: '25' })).toBeCloseTo((5100 * 60) / 1500, 6)
  })
  it('keeps the steps of two back-to-back runs apart', async () => {
    const second = { startDate: stamp(2400), endDate: stamp(4200) }
    const xml = wrap(workout() + workout(second) + covering(850) + Array.from({ length: 6 }, (_, i) => steps(2400 + i * 300, 2700 + i * 300, 500)).join(''))
    const runs = (await parse(xml)).runs
    expect(runs.map(r => Math.round(r.cadence!))).toEqual([170, 100])
  })
})
