export interface XY { x: number; y: number }
export interface ChartSize { width: number; height: number; pad: number }

const round = (n: number) => Math.round(n * 100) / 100

/** Maps a series into an SVG box. y grows upward on screen unless `invert` is set (for "lower is better"). */
export function scaleSeries(series: readonly XY[], size: ChartSize, options: { invert?: boolean } = {}) {
  const data = series.filter(p => Number.isFinite(p.x) && Number.isFinite(p.y))
  if (!data.length) return { points: [] as [number, number][], d: '' }
  const xs = data.map(p => p.x), ys = data.map(p => p.y)
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const innerW = size.width - 2 * size.pad
  const innerH = size.height - 2 * size.pad
  const points = data.map(p => {
    const fx = x1 === x0 ? 0.5 : (p.x - x0) / (x1 - x0)
    const fy = y1 === y0 ? 0.5 : (p.y - y0) / (y1 - y0)
    const up = options.invert ? 1 - fy : fy
    return [round(size.pad + fx * innerW), round(size.pad + (1 - up) * innerH)] as [number, number]
  })
  const d = points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x} ${y}`).join(' ')
  return { points, d }
}

/** Keeps at most `max` points, evenly spread, always including the first and the last. */
export function thin<T>(series: readonly T[], max: number): T[] {
  if (series.length <= max) return [...series]
  const out: T[] = []
  for (let i = 0; i < max; i++) out.push(series[Math.round((i * (series.length - 1)) / (max - 1))]!)
  return out
}
