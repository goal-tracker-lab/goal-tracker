import type { Domain, DomainWithSnapshot, Observation } from '../domain.ts'
import type { MetricDef } from '../progress.ts'
import { boundsFor, estimateZones, recoveryDrops, steadyMetrics, type Bounds, type Settings, type SteadyResult, type Zones } from './metrics.ts'
import { overlayOf } from './overlay.ts'
import { readRun, restingDaysOf, runDomain, type RunPayload } from './import.ts'

/** What a running observation carries once its traces and overlay have been read and the metrics derived. */
export interface RunDerived {
  miles?: number
  pace?: number
  steady?: { avg: number; drift: number; efficiency: number }
  /** Why a steady window the user entered gave no numbers; absent when it worked or none was entered. */
  steadyIssue?: Exclude<SteadyResult, { state: 'ready' }>
  recovery1?: number
  recovery2?: number
  pctZone2?: number
  /** Seconds in each zone, the cut-offs the run was judged by, and run time with no heart-rate reading. */
  zones?: { values: Zones; bounds: Bounds; unclassified: number }
}
export type EnrichedPayload = RunPayload & { derived: RunDerived }

const effectiveMiles = (payload: RunPayload, overlayMiles: number | undefined) => overlayMiles ?? payload.miles

/**
 * Running observations with `derived` metrics added to the payload, ready for goalProgress. Derived values
 * are computed on read from the stored traces, the overlay and the current settings; none are stored.
 */
export async function loadRunObservations(live: Domain & Partial<Pick<DomainWithSnapshot, 'snapshot'>>, settings: Settings): Promise<Observation[]> {
  // Every run needs its traces and annotations: read those tables once instead of asking per run.
  const domain: Domain = live.snapshot ? await live.snapshot(['observation', 'seriesChunk', 'annotation']) : live
  const out: Observation[] = []
  const newestResting = new Set((await restingDaysOf(domain)).map(d => `${d.day}:${d.t}`))
  for (const observation of await domain.observations.list(runDomain)) {
    if (observation.kind === 'resting-hr') {
      // Several readings of one day are all stored; only the newest counts.
      if (newestResting.has(`${observation.day}:${(observation.payload as { t: number }).t}`)) out.push(observation)
      continue
    }
    if (observation.kind !== 'run') { out.push(observation); continue }
    const run = await readRun(domain, observation.id)
    if (!run) continue
    const overlay = await overlayOf(domain, observation.id)
    const derived: RunDerived = {}
    const miles = effectiveMiles(run.payload, overlay.miles)
    const { seconds } = run.payload
    if (miles !== undefined) derived.miles = miles
    if (miles && miles > 0 && seconds > 0) derived.pace = seconds / 60 / miles
    const steady = steadyMetrics(run.facts, overlay)
    if (steady.state === 'ready') derived.steady = { avg: steady.avg, drift: steady.drift, efficiency: steady.efficiency }
    // No window and no treadmill setting is just an unfilled form; a window without speed or incline needs a word.
    else if (steady.reason !== 'missing-inputs' || (overlay.steadyFrom !== undefined && overlay.steadyTo !== undefined)) derived.steadyIssue = steady
    const [drop1, drop2] = recoveryDrops(run.facts)
    if (drop1 !== undefined) derived.recovery1 = drop1
    if (drop2 !== undefined) derived.recovery2 = drop2
    const bounds = (run.annotations.bounds as Bounds | undefined) ?? boundsFor(settings)
    const zones = estimateZones(run.facts, bounds)
    if (zones.pct2 !== undefined) derived.pctZone2 = zones.pct2
    if (zones.covered > 0) derived.zones = { values: zones.values, bounds, unclassified: zones.unclassified }
    out.push({ ...observation, payload: { ...run.payload, derived } satisfies EnrichedPayload })
  }
  return out
}

const ofRun = (pick: (payload: EnrichedPayload) => number | undefined) => (o: Observation) =>
  o.kind === 'run' ? pick(o.payload as EnrichedPayload) : undefined

/** Metrics a running goal can track; keys are what `Goal.metricKey` holds. */
export const runMetrics: Record<string, MetricDef> = {
  'run.miles': { key: 'run.miles', extract: ofRun(p => p.derived.miles) },
  'run.pace': { key: 'run.pace', extract: ofRun(p => p.derived.pace) },
  'run.avgHr': { key: 'run.avgHr', extract: ofRun(p => p.avg) },
  'run.steadyAvgHr': { key: 'run.steadyAvgHr', extract: ofRun(p => p.derived.steady?.avg) },
  'run.steadyDrift': { key: 'run.steadyDrift', extract: ofRun(p => p.derived.steady?.drift) },
  'run.steadyEfficiency': { key: 'run.steadyEfficiency', extract: ofRun(p => p.derived.steady?.efficiency) },
  'run.recovery1': { key: 'run.recovery1', extract: ofRun(p => p.derived.recovery1) },
  'run.recovery2': { key: 'run.recovery2', extract: ofRun(p => p.derived.recovery2) },
  'run.cadence': { key: 'run.cadence', extract: ofRun(p => p.cadence) },
  'run.pctZone2': { key: 'run.pctZone2', extract: ofRun(p => p.derived.pctZone2) },
  'run.restingHr': {
    key: 'run.restingHr',
    extract: o => (o.kind === 'resting-hr' ? (o.payload as { rhr: number }).rhr : undefined),
  },
}
