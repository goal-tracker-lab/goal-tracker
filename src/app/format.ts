/** Small display helpers, kept pure so they can be tested without a browser. */

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** `goal-tracker-2026-12-26.json`, from a local calendar day. */
export const backupFileName = (day: string) => `goal-tracker-${day}.json`

export function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function plural(count: number, one: string, many = one + 's'): string {
  return `${count} ${count === 1 ? one : many}`
}
