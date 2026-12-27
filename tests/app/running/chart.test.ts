import { describe, expect, it } from 'vitest'
import { scaleSeries, thin } from '../../../src/app/running/chart.ts'

const size = { width: 100, height: 50, pad: 5 }

describe('chart scaling', () => {
  it('maps the lowest value to the bottom and the highest to the top, inside the padding', () => {
    const { points } = scaleSeries([{ x: 0, y: 10 }, { x: 10, y: 20 }], size)
    expect(points[0]).toEqual([5, 45])
    expect(points[1]).toEqual([95, 5])
  })
  it('draws a flat series in the middle instead of dividing by zero', () => {
    const { points } = scaleSeries([{ x: 0, y: 7 }, { x: 5, y: 7 }], size)
    expect(points.map(p => p[1])).toEqual([25, 25])
  })
  it('places a single point in the middle', () => {
    expect(scaleSeries([{ x: 3, y: 3 }], size).points).toEqual([[50, 25]])
  })
  it('returns nothing for an empty series and ignores values that are not numbers', () => {
    expect(scaleSeries([], size).points).toEqual([])
    expect(scaleSeries([{ x: 0, y: NaN }, { x: 1, y: 4 }], size).points).toHaveLength(1)
  })
  it('can show the better direction upward for measures where lower is better', () => {
    const up = scaleSeries([{ x: 0, y: 1 }, { x: 1, y: 2 }], size).points
    const flipped = scaleSeries([{ x: 0, y: 1 }, { x: 1, y: 2 }], size, { invert: true }).points
    expect(up[0]![1]).toBeGreaterThan(up[1]![1])
    expect(flipped[0]![1]).toBeLessThan(flipped[1]![1])
  })
  it('writes a path that starts with a move and continues with lines', () => {
    expect(scaleSeries([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 0 }], size).d).toMatch(/^M[\d.]+ [\d.]+ L[\d.]+ [\d.]+ L[\d.]+ [\d.]+$/)
  })
  it('thins a long series to at most the given count, keeping the first and last point', () => {
    const long = Array.from({ length: 5000 }, (_, i) => ({ x: i, y: i % 7 }))
    const short = thin(long, 300)
    expect(short.length).toBeLessThanOrEqual(300)
    expect(short[0]).toEqual(long[0])
    expect(short.at(-1)).toEqual(long.at(-1))
    expect(thin(long.slice(0, 10), 300)).toHaveLength(10)
  })
})
