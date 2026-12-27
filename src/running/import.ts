import type { Domain, Observation } from '../domain.ts'
import { SeriesIncompleteError, SeriesMismatchError } from '../domain.ts'
import { finalizeRun, type RestingDay, type RunBatch, type RunRecord } from './batch.ts'
import { boundsFor, coveredHrSeconds, maxGap, minimumHrCoverage, type Settings, type RunFacts, type Zones } from './metrics.ts'
import { decodeTraces, encodeTraces, type Traces } from './traces.ts'

export const runDomain = 'running'

/** What is stored in a run observation's payload: everything except the traces. */
export interface RunPayload {
  origin: RunRecord['origin']
  start: number
  end: number
  seconds: number
  elapsed: number
  indoor?: boolean
  miles?: number
  energy?: number
  avg?: number
  max?: number
  cadence?: number
  minuteBuckets?: boolean
  recordedZones?: Zones
  drop1?: number
  drop2?: number
  title?: string
}

export const runPayloadOf = (observation: Observation) => observation.payload as RunPayload

const defined = <T extends object>(object: T): Partial<T> =>
  Object.fromEntries(Object.entries(object).filter(([, v]) => v !== undefined)) as Partial<T>

const payloadFrom = (run: ReturnType<typeof finalizeRun>): RunPayload => defined({
  origin: run.origin, start: run.start, end: run.end, seconds: run.seconds, elapsed: run.elapsed, indoor: run.indoor,
  miles: run.miles, energy: run.energy, avg: run.avg, max: run.max, cadence: run.cadence, minuteBuckets: run.minuteBuckets,
  recordedZones: run.recordedZones, drop1: run.drop1, drop2: run.drop2, title: run.title,
}) as RunPayload

export interface ImportSummary { added: number; updated: number; hidden: number; restingDays: number; ignored: number }

type StoredTraces = { state: 'none' } | { state: 'incomplete' } | { state: 'ok'; traces: Traces }

/** `incomplete` means the observation says it has a series but not every chunk has arrived on this device yet. */
async function readTraces(domain: Domain, id: string): Promise<StoredTraces> {
  try {
    const bytes = await domain.observations.getSeries(id)
    return bytes.length ? { state: 'ok', traces: decodeTraces(bytes) } : { state: 'none' }
  } catch (error) {
    // A mismatch with every chunk present will not fix itself by syncing, so it is treated as no trace and rewritten.
    if (error instanceof SeriesMismatchError) return { state: 'none' }
    if (error instanceof SeriesIncompleteError) return { state: 'incomplete' }
    throw error
  }
}

/**
 * An Apple workout trace that covers most of the run beats a partial trace, even with fewer samples.
 * Otherwise preserve the preference for more readings and the finer trace when counts are tied.
 */
function chooseTraces(old: { traces: Traces; minuteBuckets?: boolean } | undefined, fresh: RunRecord) {
  if (!old) return { traces: fresh.traces, minuteBuckets: fresh.minuteBuckets }
  let keepHr = !fresh.traces.hr.length || (old.traces.hr.length >= fresh.traces.hr.length &&
    ((fresh.minuteBuckets && !old.minuteBuckets) || old.traces.hr.length > fresh.traces.hr.length))
  if (fresh.origin === 'apple') {
    const elapsed = (fresh.end - fresh.start) / 1000
    const required = elapsed * minimumHrCoverage
    const oldCoversRun = coveredHrSeconds(old.traces.hr, elapsed, maxGap(old)) >= required
    const freshCoversRun = coveredHrSeconds(fresh.traces.hr, elapsed, maxGap(fresh)) >= required
    if (oldCoversRun !== freshCoversRun) keepHr = oldCoversRun
  }
  const keepRecovery = old.traces.recovery.length > fresh.traces.recovery.length
  return {
    traces: {
      hr: keepHr ? old.traces.hr : fresh.traces.hr,
      recovery: keepRecovery ? old.traces.recovery : fresh.traces.recovery,
    },
    minuteBuckets: keepHr ? old.minuteBuckets : fresh.minuteBuckets,
  }
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i])
const weekMs = 7 * 86_400_000

/** Mean of the resting readings in the seven days up to and including `asOf`. */
export function rollingRestingHr(days: { day: string; rhr: number }[], asOf: string): number | undefined {
  const end = Date.parse(asOf)
  const values = days.filter(d => { const distance = end - Date.parse(d.day); return distance >= 0 && distance < weekMs })
  if (values.length) return Math.round(values.reduce((sum, d) => sum + d.rhr, 0) / values.length)
}

/**
 * One observation per reading (day and time), never overwritten, so devices that import different readings
 * of one day simply end up with all of them; `restingDaysOf` picks the newest of each day when reading.
 */
const restingKey = (day: RestingDay) => `rhr:${day.day}:${day.t}`

/** The newest resting reading of each day, oldest day first. */
export async function restingDaysOf(domain: Domain): Promise<RestingDay[]> {
  const newest = new Map<string, RestingDay>()
  for (const o of await domain.observations.list(runDomain)) {
    if (o.kind !== 'resting-hr') continue
    const { rhr, t } = o.payload as { rhr: number; t: number }
    if ((newest.get(o.day)?.t ?? -Infinity) < t) newest.set(o.day, { day: o.day, rhr, t })
  }
  return [...newest.values()].sort((a, b) => a.day.localeCompare(b.day))
}

/** Writes a batch. Idempotent: the same run from the same source is one observation on every device. */
export async function importBatch(
  domain: Domain, batch: RunBatch, settings: Settings, onProgress?: (done: number, total: number) => void,
): Promise<ImportSummary> {
  const summary: ImportSummary = { added: 0, updated: 0, hidden: 0, restingDays: 0, ignored: batch.ignored }
  for (const day of batch.restingDays) {
    const key = restingKey(day)
    if ((await domain.observations.status(domain.observations.idFor(runDomain, key))) === 'removed') continue
    await domain.observations.import({
      domain: runDomain, kind: 'resting-hr', sourceKey: key, occurredAt: new Date(day.t).toISOString(),
      day: day.day, source: 'health', payload: { rhr: day.rhr, t: day.t },
    })
    summary.restingDays++
  }
  const rhrDays = await restingDaysOf(domain)

  let done = 0
  for (const raw of batch.runs) {
    const id = domain.observations.idFor(runDomain, raw.sourceKey)
    const status = await domain.observations.status(id)
    if (status === 'removed') { summary.hidden++; onProgress?.(++done, batch.runs.length); continue }

    const before = status === 'live' ? await domain.observations.get(id) : undefined
    const oldPayload = before ? runPayloadOf(before) : undefined
    const stored = before ? await readTraces(domain, id) : ({ state: 'none' } as const)
    const oldTraces = stored.state === 'ok' ? stored.traces : undefined
    // Chunks that have not arrived yet look like "no trace"; writing then could replace a finer trace with a coarser one.
    const incomplete = stored.state === 'incomplete'
    const chosen = chooseTraces(oldTraces && { traces: oldTraces, minuteBuckets: oldPayload?.minuteBuckets }, raw)
    // The averages must describe the trace that is kept, so the kept trace's own bucket flag is used, never the new file's.
    const { minuteBuckets: _fresh, ...rawWithoutFlag } = raw
    const run = finalizeRun({ ...rawWithoutFlag, traces: chosen.traces, ...(chosen.minuteBuckets === undefined ? {} : { minuteBuckets: chosen.minuteBuckets }) })
    const fresh = payloadFrom(run)
    if (incomplete) { delete fresh.avg; delete fresh.max; delete fresh.minuteBuckets }
    const payload = { ...oldPayload, ...fresh }
    if (!incomplete && chosen.minuteBuckets === undefined) delete payload.minuteBuckets
    // Averages come from the kept trace; an average left over from a trace that was replaced would be stale.
    if (!incomplete) { if (fresh.avg === undefined) delete payload.avg; if (fresh.max === undefined) delete payload.max }

    await domain.observations.import({
      domain: runDomain, kind: 'run', sourceKey: raw.sourceKey, occurredAt: new Date(raw.start).toISOString(),
      day: raw.day, source: raw.origin, payload,
    })
    if (!incomplete) {
      const bytes = encodeTraces(chosen.traces)
      if (!oldTraces || !sameBytes(bytes, encodeTraces(oldTraces))) await domain.observations.setSeries(id, bytes)
    }
    // The zone bounds a run was judged by are fixed the first time it is seen.
    if (!('bounds' in (await domain.annotations.list(id)))) {
      await domain.annotations.set(id, 'bounds', boundsFor(settings, rollingRestingHr(rhrDays, run.day)))
    }
    if (status === 'live') summary.updated++
    else summary.added++
    onProgress?.(++done, batch.runs.length)
  }
  return summary
}

export interface ReadRun { observation: Observation; payload: RunPayload; facts: RunFacts; annotations: Record<string, unknown> }

/** A run with its traces decoded, ready for the metrics. */
export async function readRun(domain: Domain, id: string): Promise<ReadRun | undefined> {
  const observation = await domain.observations.get(id)
  if (!observation || observation.kind !== 'run') return undefined
  const payload = runPayloadOf(observation)
  const stored = await readTraces(domain, id)
  const traces = stored.state === 'ok' ? stored.traces : { hr: [], recovery: [] }
  const facts: RunFacts = defined({
    seconds: payload.seconds, elapsed: payload.elapsed, hr: traces.hr, recovery: traces.recovery,
    minuteBuckets: payload.minuteBuckets, recordedZones: payload.recordedZones, drop1: payload.drop1, drop2: payload.drop2,
  }) as RunFacts
  return { observation, payload, facts, annotations: await domain.annotations.list(id) }
}
