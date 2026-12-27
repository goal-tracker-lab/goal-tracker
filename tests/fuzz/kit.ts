import { createDomain, type Domain } from '../../src/domain.ts'
import { createIdFactory } from '../../src/ids.ts'
import { MemoryStore } from '../../src/memory-store.ts'
import { tableNames } from '../../src/schema.ts'
import type { StoredRow } from '../../src/store.ts'

/** Number of seeds per property; override with FUZZ_SEEDS, start with FUZZ_SEED_BASE. */
export const SEEDS = Number(process.env.FUZZ_SEEDS ?? 300)
export const SEED_BASE = Number(process.env.FUZZ_SEED_BASE ?? 1)

/** mulberry32: small, seedable, reproducible. */
export function rng(seed: number) {
  let s = seed >>> 0
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1))
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!
  const chance = (p: number) => next() < p
  const shuffle = <T>(xs: T[]): T[] => {
    const out = [...xs]
    for (let i = out.length - 1; i > 0; i--) { const j = int(0, i); [out[i], out[j]] = [out[j]!, out[i]!] }
    return out
  }
  return { next, int, pick, chance, shuffle }
}
export type Rng = ReturnType<typeof rng>

export const secret = new Uint8Array(32).fill(7)
/** Canonical 22-character ids (snapshot import rejects anything else). */
export const canonical = (tag: string, n: number) => `${tag}${n}`.padEnd(21, '_') + 'A'

export interface Device { name: string; store: MemoryStore; domain: Domain }

/** N replicas on one controllable clock, each with its own skew so the HLC is exercised. */
export function makeDevices(r: Rng, n: number, options: { chunkSize?: number; skew?: boolean } = {}) {
  const clock = { time: 1_000_000 }
  let counter = 0
  const devices: Device[] = Array.from({ length: n }, (_, i) => {
    const name = String.fromCharCode(97 + i)
    const skew = options.skew === false ? 0 : r.int(-3000, 3000)
    const store = new MemoryStore(name, () => clock.time + skew)
    const domain = createDomain({ store, ids: createIdFactory(secret), newId: () => canonical(name, ++counter) },
      { chunkSize: options.chunkSize ?? 16 })
    return { name, store, domain }
  })
  return { devices, clock, advance: (ms: number) => { clock.time += ms } }
}

/** Every cell of `from` that `filter` keeps, merged into `into` through the real mergeFrom (an interrupted sync). */
export function partialMerge(into: MemoryStore, from: MemoryStore, keep: () => boolean, options: { rowPrefix?: boolean } = {}) {
  const subset = new MemoryStore('partial', () => 0)
  const theirs = (from as unknown as { tables: Map<string, Map<string, Map<string, unknown>>> }).tables
  const mine = (subset as unknown as { tables: Map<string, Map<string, Map<string, unknown>>> }).tables
  // One write (one stamp on one row) travels as one message, as an Evolu change does; messages arrive or not.
  // rowPrefix: within one row, messages arrive oldest first (only a prefix of a row's history is delivered).
  type S = { ms: number; counter: number; node: string }
  const key = (s: S) => `${s.ms}/${s.counter}/${s.node}`
  const order = (a: S, b: S) => a.ms - b.ms || a.counter - b.counter || (a.node < b.node ? -1 : a.node > b.node ? 1 : 0)
  const decided = new Map<string, boolean>()
  for (const [table, rows] of theirs) {
    for (const [id, cells] of rows) {
      if (options.rowPrefix) {
        const stamps = [...new Map([...cells.values()].map(c => [key((c as { stamp: S }).stamp), (c as { stamp: S }).stamp])).values()].sort(order)
        // State keeps only the newest write per column, so a row the receiver has never seen comes whole
        // (in Evolu's history its creating write would come first).
        const known = (into as unknown as { tables: Map<string, Map<string, unknown>> }).tables.get(table)?.has(id)
        const whole = known ? undefined : keep()
        let open = true
        for (const s of stamps) {
          if (whole !== undefined) { decided.set(`${table}/${id}/${key(s)}`, whole); continue } open = open && keep(); decided.set(`${table}/${id}/${key(s)}`, open) }
      }
      for (const [column, cell] of cells) {
        const { stamp } = cell as { stamp: S }
        const message = `${table}/${id}/${key(stamp)}`
        if (!decided.has(message)) decided.set(message, keep())
        if (!decided.get(message)) continue
        if (!mine.has(table)) mine.set(table, new Map())
        if (!mine.get(table)!.has(id)) mine.get(table)!.set(id, new Map())
        mine.get(table)!.get(id)!.set(column, cell)
      }
    }
  }
  into.mergeFrom(subset)
}

/** A copy of a replica's cells under the same node name (for order-of-merge experiments). */
export function cloneStore(source: MemoryStore, node: string, now: () => number) {
  const copy = new MemoryStore(node, now)
  copy.mergeFrom(source)
  return copy
}

/** Full sync of all replicas: every ordered pair, twice round. */
export function fullSync(stores: MemoryStore[]) {
  for (let round = 0; round < 2; round++) for (const a of stores) for (const b of stores) if (a !== b) a.mergeFrom(b)
}

const plain = (v: unknown): unknown => v instanceof Uint8Array ? `bytes:${Buffer.from(v).toString('hex')}` : v

/** Every row of every table, deleted included, in a comparable form. */
export async function dumpRows(store: MemoryStore, options: { withUpdatedAt?: boolean; dropNulls?: boolean } = {}) {
  const out: Record<string, Record<string, unknown>[]> = {}
  for (const table of tableNames) {
    const rows = await store.list(table, { includeDeleted: true })
    out[table] = rows.map((row: StoredRow) => {
      const entries = Object.entries(row)
        .filter(([k, v]) => (options.withUpdatedAt !== false || k !== 'updatedAt') && !(options.dropNulls && v === null))
        .map(([k, v]) => [k, plain(v)] as const)
        .sort(([a], [b]) => (a < b ? -1 : 1))
      return Object.fromEntries(entries)
    }).sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1))
  }
  return out
}

/** Raw cells (value + stamp) for comparing merge order results exactly. */
export function dumpCells(store: MemoryStore) {
  const tables = (store as unknown as { tables: Map<string, Map<string, Map<string, { value: unknown; stamp: unknown }>>> }).tables
  const out: string[] = []
  for (const [table, rows] of tables) for (const [id, cells] of rows) for (const [column, cell] of cells) {
    out.push(JSON.stringify([table, id, column, plain(cell.value), cell.stamp]))
  }
  return out.sort()
}

const settle = async <T>(work: () => Promise<T>): Promise<T | string> => {
  try { return await work() } catch (error) { return `error:${(error as Error).name}:${(error as Error).message}` }
}

/** Every domain-level view a screen would read. */
export async function domainView(domain: Domain, store: MemoryStore, settingKeys: readonly string[]) {
  const { overlayOf } = await import('../../src/running/overlay.ts')
  const { findDuplicateRuns } = await import('../../src/running/duplicates.ts')
  const { restingDaysOf, readRun } = await import('../../src/running/import.ts')
  const goals = await domain.goals.list()
  const plans = (await store.list('plan')).map(p => p.id).sort()
  const slots: Record<string, unknown> = {}
  for (const plan of plans) {
    slots[plan] = await Promise.all((await domain.slots.list(plan)).map(async s => ({ ...s, run: await domain.links.effectiveRun(s.id) })))
  }
  const observations = await Promise.all((await domain.observations.list()).map(async o => ({
    ...o,
    annotations: await domain.annotations.list(o.id),
    slot: await domain.links.slotFor(o.id),
    series: await settle(async () => plain(await domain.observations.getSeries(o.id))),
    overlay: await overlayOf(domain, o.id),
    read: await settle(async () => { const r = await readRun(domain, o.id); return r && { facts: r.facts, payload: r.payload } }),
  })))
  const settings = Object.fromEntries(await Promise.all(settingKeys.map(async k => [k, await domain.settings.get(k)] as const)))
  return { goals, slots, observations, settings, duplicates: await findDuplicateRuns(domain), resting: await restingDaysOf(domain) }
}

/** Runs `body` for every seed and reports the first failing seed with a reproduction hint. */
export async function forSeeds(label: string, body: (seed: number) => Promise<void>) {
  for (let seed = SEED_BASE; seed < SEED_BASE + SEEDS; seed++) {
    try { await body(seed) } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`${label} failed at seed ${seed} (rerun: FUZZ_SEED_BASE=${seed} FUZZ_SEEDS=1): ${message}`, { cause: error })
    }
  }
}
