import { describe, expect, it } from 'vitest'
import { dayLabel, duration, metricInfo, pace, miles, progressText } from '../../../src/app/running/format.ts'

describe('running formats', () => {
  it('shows pace as minutes and seconds per mile', () => {
    expect(pace(9.5)).toBe('9:30 /mi')
    expect(pace(8 + 59.7 / 60)).toBe('9:00 /mi')           // never "8:60"
    expect(pace(undefined)).toBe('—')
    expect(pace(0)).toBe('—')
    expect(pace(Infinity)).toBe('—')
  })
  it('shows a duration as h:mm:ss or m:ss', () => {
    expect(duration(59)).toBe('0:59')
    expect(duration(1800)).toBe('30:00')
    expect(duration(3725)).toBe('1:02:05')
    expect(duration(undefined)).toBe('—')
  })
  it('shows miles with two decimals and drops needless zeros past one', () => {
    expect(miles(3.1)).toBe('3.10 mi')
    expect(miles(0)).toBe('0.00 mi')
    expect(miles(undefined)).toBe('—')
  })
  it('names a day in the user\'s terms, from the calendar day without time zone drift', () => {
    expect(dayLabel('2026-12-26')).toBe('Sat, Dec 26')
    expect(dayLabel('2027-01-01')).toBe('Fri, Jan 1')
    expect(dayLabel('not a day')).toBe('not a day')
  })
  it('knows every metric a goal can track, with a label, a unit and which way is better', () => {
    for (const key of ['run.miles', 'run.pace', 'run.avgHr', 'run.steadyAvgHr', 'run.steadyDrift', 'run.steadyEfficiency', 'run.recovery1', 'run.recovery2', 'run.pctZone2', 'run.restingHr']) {
      const info = metricInfo(key)
      expect(info.label.length).toBeGreaterThan(2)
      expect(['increase', 'decrease']).toContain(info.better)
    }
    expect(metricInfo('run.pace').better).toBe('decrease')
    expect(metricInfo('run.miles').better).toBe('increase')
    expect(metricInfo('run.restingHr').better).toBe('decrease')
    expect(metricInfo('unknown.thing').label).toBe('unknown.thing')
  })
  it('turns progress into a sentence', () => {
    const goal = { id: 'g', domain: 'running', title: 't', metricKey: 'run.miles', direction: 'increase' as const, target: 6.2, unit: 'mi', startDay: '2026-12-01', endDay: null, status: 'active' as const }
    expect(progressText(goal, { state: 'no-data' })).toBe('No runs yet in this goal.')
    expect(progressText(goal, { state: 'in-progress', points: 3, baseline: 2, latest: 3, best: 3.1, reached: false, remaining: 3.1, fraction: 0.26 })).toBe('Best 3.10 mi · 3.10 mi to go')
    expect(progressText(goal, { state: 'in-progress', points: 3, baseline: 2, latest: 6.5, best: 6.5, reached: true, remaining: 0, fraction: 1 })).toBe('Reached: 6.50 mi')
    expect(progressText({ ...goal, target: null }, { state: 'in-progress', points: 1, baseline: 2, latest: 2, best: 2, reached: false })).toBe('Latest 2.00 mi')
  })
})
