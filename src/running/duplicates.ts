import type { Domain } from '../domain.ts'
import { runDomain, runPayloadOf } from './import.ts'

/** Two runs are the same effort when their overlap is at least this share of the shorter one. */
const minimumOverlap = 0.8

/**
 * Groups of live run observations that cover the same stretch of time, e.g. one workout imported once from
 * Apple Health and once from Health Auto Export. Only reports; deciding which to keep is the caller's.
 */
export async function findDuplicateRuns(domain: Domain): Promise<string[][]> {
  const runs = (await domain.observations.list(runDomain))
    .filter(o => o.kind === 'run' && runPayloadOf(o).origin !== 'manual')
    .map(o => ({ id: o.id, start: runPayloadOf(o).start, end: runPayloadOf(o).end }))
    .sort((a, b) => a.start - b.start)

  const parent = new Map(runs.map(r => [r.id, r.id]))
  const find = (id: string): string => (parent.get(id) === id ? id : find(parent.get(id)!))
  for (let i = 0; i < runs.length; i++) {
    for (let j = i + 1; j < runs.length && runs[j]!.start < runs[i]!.end; j++) {
      const a = runs[i]!
      const b = runs[j]!
      const overlap = Math.min(a.end, b.end) - b.start
      if (overlap >= minimumOverlap * Math.min(a.end - a.start, b.end - b.start)) parent.set(find(b.id), find(a.id))
    }
  }
  const groups = new Map<string, string[]>()
  for (const r of runs) groups.set(find(r.id), [...(groups.get(find(r.id)) ?? []), r.id])
  return [...groups.values()].filter(g => g.length > 1)
}
