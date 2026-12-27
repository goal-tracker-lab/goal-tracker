import { loadSnapshotStore } from './snapshot-store.ts'
import type { TableName } from './schema.ts'
import { compareByPosition, positionBetween } from './order.ts'
import { sha256 } from '@noble/hashes/sha2.js'
import type { IdFactory } from './ids.ts'
import { compareInstants, instantOf } from './time.ts'
import type { Store, StoredRow } from './store.ts'

export const defaultChunkSize = 256 * 1024
export const directions = ['increase', 'decrease', 'hit'] as const
export const goalStatuses = ['active', 'done', 'dropped'] as const
export type Direction = (typeof directions)[number]
export type GoalStatus = (typeof goalStatuses)[number]

export interface Goal {
  id: string; domain: string; title: string; metricKey: string; direction: Direction
  target: number | null; unit: string | null; startDay: string; endDay: string | null; status: GoalStatus
}
export type GoalInput = Omit<Goal, 'id' | 'status' | 'endDay'> & { endDay?: string | null; status?: GoalStatus }
export interface Slot {
  id: string; planId: string; position: string; title: string; detail: string | null
  scheduledDay: string | null; optional: boolean; doneAt: string | null
}
export interface SlotInput { title: string; detail?: string | null; scheduledDay?: string | null; optional?: boolean }
export interface Observation {
  id: string; domain: string; kind: string; occurredAt: string; day: string; source: string; payload: unknown
}
export interface ObservationInput {
  domain: string; kind: string; sourceKey: string; occurredAt: string; day: string; source: string; payload: unknown
}

export class SeriesIncompleteError extends Error {
  constructor(observationId: string, have: number, want: number) {
    super(`Series for ${observationId} has ${have} of ${want} chunks; sync again before reading it.`)
    this.name = 'SeriesIncompleteError'
  }
}

/** Every chunk is present but together they do not hash to the stored digest: a mix of two versions or an interrupted write. */
export class SeriesMismatchError extends SeriesIncompleteError {
  constructor(observationId: string, count: number) {
    super(observationId, count, count)
    this.name = 'SeriesMismatchError'
    this.message = `Series for ${observationId} has all ${count} chunks but they do not match the stored digest; it must be written again.`
  }
}

export interface DomainDeps { store: Store; ids: IdFactory; newId?: () => string }

const randomId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
/**
 * A sync can bring in some of a row's writes before the write that created it (it sends by time ranges over several
 * rounds). Such a row exists but is not readable yet; screens treat it as not there until the rest arrives.
 */
const hasColumns = (row: StoredRow, columns: readonly string[]) => columns.every(c => row[c] !== undefined && row[c] !== null)
const goalColumns = ['domain', 'title', 'metricKey', 'direction', 'startDay', 'status'] as const
const slotColumns = ['planId', 'position', 'title'] as const
const observationColumns = ['domain', 'kind', 'occurredAt', 'day', 'source', 'payload'] as const
const str = (row: StoredRow, column: string) => row[column] as string
const strOrNull = (row: StoredRow, column: string) => (row[column] ?? null) as string | null

function toGoal(row: StoredRow): Goal {
  return {
    id: row.id, domain: str(row, 'domain'), title: str(row, 'title'), metricKey: str(row, 'metricKey'),
    direction: str(row, 'direction') as Direction, target: (row.target ?? null) as number | null,
    unit: strOrNull(row, 'unit'), startDay: str(row, 'startDay'), endDay: strOrNull(row, 'endDay'),
    status: str(row, 'status') as GoalStatus,
  }
}
function toSlot(row: StoredRow): Slot {
  return {
    id: row.id, planId: str(row, 'planId'), position: str(row, 'position'), title: str(row, 'title'),
    detail: strOrNull(row, 'detail'), scheduledDay: strOrNull(row, 'scheduledDay'),
    optional: row.optional === 1, doneAt: strOrNull(row, 'doneAt'),
  }
}
function toObservation(row: StoredRow): Observation {
  return {
    id: row.id, domain: str(row, 'domain'), kind: str(row, 'kind'), occurredAt: str(row, 'occurredAt'),
    day: str(row, 'day'), source: str(row, 'source'), payload: JSON.parse(str(row, 'payload')),
  }
}

function createDomainCore(deps: DomainDeps, options: { chunkSize?: number } = {}) {
  const { store, ids } = deps
  const newId = deps.newId ?? randomId
  const chunkSize = options.chunkSize ?? defaultChunkSize

  /**
   * Marks a row live with a fresh write. Done unconditionally: another device may have deleted the row
   * since this one last synced, and only a newer write to the deleted flag beats that delete.
   */
  const markLive = (table: Parameters<Store['restore']>[0], id: string) => store.restore(table, id)
  const sortedSlots = async (planId: string) =>
    (await store.list('slot', { where: { planId } })).filter(r => hasColumns(r, slotColumns)).map(toSlot).sort(compareByPosition)

  /** Neighbour positions for inserting right after `afterId` (null = at the start, undefined = at the end). */
  async function neighbours(planId: string, afterId: string | null | undefined, ignoreId?: string) {
    const slots = (await sortedSlots(planId)).filter(s => s.id !== ignoreId)
    if (afterId === undefined) return [slots.at(-1)?.position ?? null, null] as const
    if (afterId === null) return [null, slots[0]?.position ?? null] as const
    const at = slots.findIndex(s => s.id === afterId)
    if (at < 0) throw new Error(`Slot ${afterId} is not in plan ${planId}.`)
    const before = slots[at]!.position
    // Concurrent inserts can leave equal positions; skip to the next strictly larger one.
    const next = slots.slice(at + 1).find(s => s.position > before)
    return [before, next?.position ?? null] as const
  }

  /**
   * Newest live link wins (ties by link id), for the slot and for the run: a run that was linked to
   * another slot more recently belongs to that slot. Links to removed runs are ignored.
   */
  async function effectiveRun(slotId: string): Promise<string | undefined> {
    const newestFirst = (a: StoredRow, b: StoredRow) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : -1)
    const links = (await store.list('link', { where: { slotId } })).sort(newestFirst)
    for (const link of links) {
      const observationId = str(link, 'observationId')
      if (!(await store.get('observation', observationId))) continue
      const [owner] = (await store.list('link', { where: { observationId } })).sort(newestFirst)
      if (owner?.id === link.id) return observationId
    }
    return undefined
  }

  /** The slot this run is the effective run of, if any. */
  async function slotFor(observationId: string): Promise<string | undefined> {
    const newestFirst = (a: StoredRow, b: StoredRow) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : -1)
    for (const link of (await store.list('link', { where: { observationId } })).sort(newestFirst)) {
      const slotId = str(link, 'slotId')
      if ((await effectiveRun(slotId)) === observationId) return slotId
    }
    return undefined
  }

  return {
    goals: {
      async create(input: GoalInput): Promise<string> {
        if (!directions.includes(input.direction)) throw new Error(`Invalid direction: ${String(input.direction)}`)
        const status = input.status ?? 'active'
        if (!goalStatuses.includes(status)) throw new Error(`Invalid status: ${String(status)}`)
        if (input.target !== null && !Number.isFinite(input.target)) throw new Error('A goal\'s target must be a finite number or none.')
        const id = newId()
        await store.upsert('goal', {
          id, domain: input.domain, title: input.title, metricKey: input.metricKey, direction: input.direction,
          target: input.target, unit: input.unit, startDay: input.startDay, endDay: input.endDay ?? null, status,
        })
        return id
      },
      async update(id: string, patch: Partial<Omit<Goal, 'id'>>): Promise<void> {
        if (patch.direction !== undefined && !directions.includes(patch.direction)) throw new Error(`Invalid direction: ${String(patch.direction)}`)
        if (patch.status !== undefined && !goalStatuses.includes(patch.status)) throw new Error(`Invalid status: ${String(patch.status)}`)
        if (patch.target !== undefined && patch.target !== null && !Number.isFinite(patch.target)) throw new Error('A goal\'s target must be a finite number or none.')
        if (!(await store.get('goal', id))) throw new Error(`Goal ${id} does not exist.`)
        await store.upsert('goal', { id, ...patch })
      },
      /** Soft delete; plans and runs are not touched. */
      async remove(id: string): Promise<void> {
        if (!(await store.get('goal', id))) throw new Error(`Goal ${id} does not exist.`)
        await store.softDelete('goal', id)
      },
      async get(id: string): Promise<Goal | undefined> {
        const row = await store.get('goal', id)
        return row && hasColumns(row, goalColumns) ? toGoal(row) : undefined
      },
      async list(): Promise<Goal[]> {
        return (await store.list('goal')).filter(r => hasColumns(r, goalColumns)).map(toGoal).sort((a, b) => a.startDay.localeCompare(b.startDay) || a.id.localeCompare(b.id))
      },
    },

    plans: {
      /** The id `ensure` gives the plan for (goal, key); the same on every device. */
      idFor: (goalId: string, key: string) => ids.plan(goalId, key),
      async create(input: { goalId: string; title: string; startDay: string }): Promise<string> {
        const id = newId()
        await store.upsert('plan', { id, ...input })
        return id
      },
      /** Creates the plan for (goal, key) if it does not exist yet; devices that do this offline agree on the id. */
      async ensure(key: string, input: { goalId: string; title: string; startDay: string }): Promise<string> {
        const id = ids.plan(input.goalId, key)
        if (!(await store.get('plan', id, { includeDeleted: true }))) await store.upsert('plan', { id, ...input })
        return id
      },
    },

    slots: {
      async add(planId: string, input: SlotInput, where: { after?: string | null } = {}): Promise<string> {
        const [before, after] = await neighbours(planId, where.after)
        const id = newId()
        await store.upsert('slot', {
          id, planId, position: positionBetween(before, after), title: input.title, detail: input.detail ?? null,
          scheduledDay: input.scheduledDay ?? null, optional: input.optional ? 1 : 0, doneAt: null,
        })
        return id
      },
      /**
       * Creates the slot for (plan, key) if it was never created on this device. An existing slot, even one the
       * user moved, edited or deleted, is left exactly as it is. `doneAt` is never written, so a completion
       * made elsewhere survives. Limit: a device that has not yet synced the slot writes its title, detail,
       * position and day again, which can replace an edit made meanwhile on another device; applying a
       * template is a once-per-goal action, so the UI should do it from one device.
       * `position` is the caller's fractional index.
       */
      async ensure(planId: string, key: string, input: SlotInput, position: string): Promise<string> {
        const id = ids.slot(planId, key)
        if (!(await store.get('slot', id, { includeDeleted: true }))) {
          await store.upsert('slot', {
            id, planId, position, title: input.title, detail: input.detail ?? null,
            scheduledDay: input.scheduledDay ?? null, optional: input.optional ? 1 : 0,
          })
        }
        return id
      },
      async list(planId: string): Promise<Slot[]> {
        return sortedSlots(planId)
      },
      /** One write to the slot's position; the other slots do not change. */
      async move(slotId: string, where: { after: string | null }): Promise<void> {
        const row = await store.get('slot', slotId)
        if (!row) throw new Error(`Slot ${slotId} does not exist.`)
        const [before, after] = await neighbours(str(row, 'planId'), where.after, slotId)
        await store.upsert('slot', { id: slotId, position: positionBetween(before, after) })
      },
      /** Completion is its own column; it never touches the slot's links. */
      async setDone(slotId: string, doneAt: string | null): Promise<void> {
        await store.upsert('slot', { id: slotId, doneAt })
      },
    },

    observations: {
      async import(input: ObservationInput): Promise<string> {
        instantOf(input.occurredAt)
        const id = ids.observation(input.domain, input.sourceKey)
        // Columns only: annotations, links and the series count are never touched by a re-import.
        await store.upsert('observation', {
          id, domain: input.domain, kind: input.kind, occurredAt: input.occurredAt, day: input.day,
          source: input.source, payload: JSON.stringify(input.payload),
        })
        return id
      },
      /** The id an import of this source record gets; the same on every device. */
      idFor: (domain: string, sourceKey: string) => ids.observation(domain, sourceKey),
      /** 'new' = never seen (or only part of it has synced in), 'live' = present, 'removed' = deleted by the user (an import will not bring it back). */
      async status(id: string): Promise<'new' | 'live' | 'removed'> {
        const row = await store.get('observation', id, { includeDeleted: true })
        return !row ? 'new' : row.isDeleted ? 'removed' : hasColumns(row, observationColumns) ? 'live' : 'new'
      },
      async get(id: string): Promise<Observation | undefined> {
        const row = await store.get('observation', id)
        return row && hasColumns(row, observationColumns) ? toObservation(row) : undefined
      },
      /** Soft delete. A later import of the same source record keeps it hidden. */
      async remove(id: string): Promise<void> {
        await store.softDelete('observation', id)
      },
      async list(domain?: string): Promise<Observation[]> {
        const rows = await store.list('observation', domain === undefined ? {} : { where: { domain } })
        return rows.filter(r => hasColumns(r, observationColumns)).map(toObservation).sort((a, b) => compareInstants(a.occurredAt, b.occurredAt) || a.id.localeCompare(b.id))
      },
      async setSeries(observationId: string, bytes: Uint8Array): Promise<void> {
        if (!(await store.get('observation', observationId))) throw new Error(`Observation ${observationId} does not exist.`)
        const count = Math.ceil(bytes.length / chunkSize)
        for (let seq = 0; seq < count; seq++) {
          const id = ids.chunk(observationId, seq)
          await store.upsert('seriesChunk', { id, observationId, seq, bytes: bytes.slice(seq * chunkSize, (seq + 1) * chunkSize) })
          await markLive('seriesChunk', id)
        }
        const previous = await store.list('seriesChunk', { where: { observationId } })
        for (const chunk of previous) if ((chunk.seq as number) >= count) await store.softDelete('seriesChunk', chunk.id)
        // Count and digest are written together, last, so a reader never sees them without all the chunks.
        await store.upsert('observation', { id: observationId, seriesChunks: count, seriesDigest: hex(sha256(bytes)) })
      },
      async getSeries(observationId: string): Promise<Uint8Array> {
        const observation = await store.get('observation', observationId)
        const want = (observation?.seriesChunks ?? 0) as number
        const chunks = (await store.list('seriesChunk', { where: { observationId } }))
          .filter(c => (c.seq as number) < want).sort((a, b) => (a.seq as number) - (b.seq as number))
        if (chunks.length !== want) throw new SeriesIncompleteError(observationId, chunks.length, want)
        const out = new Uint8Array(chunks.reduce((n, c) => n + (c.bytes as Uint8Array).length, 0))
        let at = 0
        for (const c of chunks) { out.set(c.bytes as Uint8Array, at); at += (c.bytes as Uint8Array).length }
        // Chunks written by two different versions of the series can all be present yet not belong together.
        if (want > 0 && hex(sha256(out)) !== observation?.seriesDigest) throw new SeriesMismatchError(observationId, want)
        return out
      },
    },

    /** App settings, one row per key so two devices editing different keys merge. Values are JSON. */
    settings: {
      async get<T = unknown>(key: string): Promise<T | undefined> {
        const value = (await store.get('meta', ids.meta('setting:' + key)))?.value
        return typeof value === 'string' ? (JSON.parse(value) as T) : undefined
      },
      async set(key: string, value: unknown): Promise<void> {
        const id = ids.meta('setting:' + key)
        await store.upsert('meta', { id, value: JSON.stringify(value) })
        await markLive('meta', id)
      },
    },

    annotations: {
      async set(observationId: string, key: string, value: unknown): Promise<void> {
        const id = ids.annotation(observationId, key)
        await store.upsert('annotation', { id, observationId, key, value: JSON.stringify(value) })
        await markLive('annotation', id)
      },
      async clear(observationId: string, key: string): Promise<void> {
        await store.softDelete('annotation', ids.annotation(observationId, key))
      },
      async list(observationId: string): Promise<Record<string, unknown>> {
        const rows = await store.list('annotation', { where: { observationId } })
        return Object.fromEntries(rows.map(r => [str(r, 'key'), JSON.parse(str(r, 'value'))]))
      },
    },

    links: {
      async link(slotId: string, observationId: string): Promise<void> {
        const id = ids.link(slotId, observationId)
        await store.upsert('link', { id, slotId, observationId })
        await markLive('link', id)
        // A slot has one run and a run belongs to one slot. Concurrent links from two devices can
        // still leave several; effectiveRun resolves those the same way on every device.
        const others = [
          ...(await store.list('link', { where: { slotId } })),
          ...(await store.list('link', { where: { observationId } })),
        ].filter(l => l.id !== id)
        for (const other of new Set(others.map(l => l.id))) await store.softDelete('link', other)
      },
      /** Removes the link. If it was the slot's run, any older conflicting links on the slot go too. */
      async unlink(slotId: string, observationId: string): Promise<void> {
        const wasEffective = (await effectiveRun(slotId)) === observationId
        await store.softDelete('link', ids.link(slotId, observationId))
        if (!wasEffective) return
        for (const other of await store.list('link', { where: { slotId } })) await store.softDelete('link', other.id)
      },
      effectiveRun,
      slotFor,
    },
  }
}

export type Domain = ReturnType<typeof createDomainCore>

/** A domain that can also take a read-only copy of some tables, for reads that touch every row. */
export type DomainWithSnapshot = Domain & { snapshot(tables: readonly TableName[]): Promise<Domain> }

export function createDomain(deps: DomainDeps, options: { chunkSize?: number } = {}): DomainWithSnapshot {
  const core = createDomainCore(deps, options)
  return Object.assign(core, {
    /**
     * A read-only domain over a copy of the given tables, loaded with one question per table. Use it for a read that
     * touches every row (all runs with their traces): one question per row is slow against a real database. The copy
     * is a moment in time; throw it away afterwards.
     */
    async snapshot(tables: readonly TableName[]): Promise<Domain> {
      return createDomainCore({ ...deps, store: await loadSnapshotStore(deps.store, tables) }, options)
    },
  })
}
