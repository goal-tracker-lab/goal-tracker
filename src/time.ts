/** Milliseconds since the epoch for an ISO-8601 timestamp; throws for text that is not one. */
export function instantOf(timestamp: string): number {
  const ms = Date.parse(timestamp)
  if (Number.isNaN(ms)) throw new Error(`"${timestamp}" is not a valid timestamp.`)
  return ms
}

/** Orders timestamps by the moment they name, so "-05:00" and "Z" spellings of one time agree. */
export const compareInstants = (a: string, b: string) => instantOf(a) - instantOf(b)
