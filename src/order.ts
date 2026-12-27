import { generateKeyBetween } from 'fractional-indexing'

/** A position string strictly between two neighbours (either may be absent). */
export function positionBetween(before: string | null, after: string | null): string {
  // The library does not reject neighbours in the wrong order; it returns a key outside the range.
  if (before !== null && after !== null && before >= after) {
    throw new Error('Neighbour positions must be in ascending order: ' + before + ' then ' + after)
  }
  return generateKeyBetween(before, after)
}

/**
 * Two devices can insert at the same place and pick equal positions; the id breaks the tie so
 * every device sorts the list identically.
 */
export function compareByPosition(a: { id: string; position: string }, b: { id: string; position: string }): number {
  if (a.position !== b.position) return a.position < b.position ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}
