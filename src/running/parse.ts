/** Small, strict readers for the loosely typed values in health exports. Each returns undefined when unsure. */

export function validDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const time = new Date(value + 'T00:00:00Z')
  return Number.isFinite(time.valueOf()) && time.toISOString().slice(0, 10) === value
}

const stamp = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?: ?[+-]\d{2}:?\d{2}|Z)$/

/** Milliseconds since the epoch for "2026-12-01 07:00:00 -0500" or ISO-8601 with an offset. A zone is required. */
export function timestamp(value: unknown): number | undefined {
  if (typeof value !== 'string' || !stamp.test(value)) return
  const normalized = value.replace(' ', 'T').replace(/ ([+-])/, '$1').replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
  const time = Date.parse(normalized)
  if (Number.isFinite(time) && validDay(value.slice(0, 10))) return time
}

/** The calendar day as written in the timestamp, i.e. the day where the user was. */
export const localDay = (value: string) => value.slice(0, 10)

export function number(value: unknown): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

export function bpm(value: unknown): number | undefined {
  const n = number(value)
  return n !== undefined && n >= 20 && n <= 270 ? n : undefined
}

export function nonnegative(value: unknown): number | undefined {
  const n = number(value)
  return n !== undefined && n >= 0 ? n : undefined
}

export function miles(value: unknown, unit: unknown): number | undefined {
  const n = nonnegative(value)
  if (n === undefined || typeof unit !== 'string') return
  const meters: Record<string, number> = { mi: 1609.344, km: 1000, m: 1, yd: 0.9144 }
  const factor = meters[unit.toLowerCase()]
  if (typeof factor === 'number') { const result = (n * factor) / 1609.344; return Number.isFinite(result) ? result : undefined }
}

export function kcal(value: unknown, unit: unknown): number | undefined {
  const n = nonnegative(value)
  if (n === undefined) return
  if (unit === 'kcal' || unit === 'Cal') return n
  if (unit === 'kJ') return n / 4.184
}
