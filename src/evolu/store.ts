import { createQueryBuilder } from '@evolu/common'
import { assertWritable, columnsOf, schema, tableNames, type TableName } from '../schema.ts'
import type { Columns, ListOptions, ReadOptions, Store, StoredRow } from '../store.ts'

/** The slice of Evolu's API this adapter uses, typed loosely on purpose: the Evolu types are schema-generic. */
interface LooseEvolu {
  upsert(table: string, values: object, options: MutationCallbacks): unknown
  update(table: string, values: object, options: MutationCallbacks): unknown
  loadQuery(query: unknown, options: { cache: boolean }): Promise<readonly Record<string, unknown>[]>
  subscribeQuery(query: unknown): (listener: () => void) => () => void
}
interface MutationCallbacks { onSuccess: () => void; onError: (error: unknown) => void }

const describeError = (error: unknown) =>
  error instanceof Error ? error.message : JSON.stringify(error, (_k, v) => (typeof v === 'bigint' ? String(v) : v))

/**
 * Store backed by an Evolu instance. Differences from MemoryStore, by Evolu's design: an unset column
 * and an explicit null read the same (both are absent from the returned row).
 */
export function createEvoluStore(evolu: unknown, evoluSchema: object): Store {
  const db = evolu as LooseEvolu
  const query = createQueryBuilder(evoluSchema as never) as unknown as (build: (db: any) => unknown) => unknown

  const mutate = (apply: (callbacks: MutationCallbacks) => unknown) =>
    new Promise<void>((resolve, reject) => {
      try {
        apply({ onSuccess: resolve, onError: error => reject(new Error(describeError(error))) })
      } catch (error) {
        reject(error)
      }
    })

  const toRow = (table: TableName, raw: Record<string, unknown>): StoredRow => {
    const row: StoredRow = {
      id: raw.id as string,
      isDeleted: raw.isDeleted === 1,
      updatedAt: Date.parse((raw.updatedAt ?? raw.createdAt) as string),
    }
    for (const column of columnsOf(table)) {
      const value = raw[column]
      if (value !== null && value !== undefined) row[column] = value as never
    }
    return row
  }

  async function select(table: TableName, options: ListOptions & { id?: string }) {
    const where: Columns = { ...options.where, ...(options.id === undefined ? {} : { id: options.id }) }
    const rows = await db.loadQuery(
      query(q => {
        let builder = q.selectFrom(table).selectAll()
        if (!options.includeDeleted) builder = builder.where('isDeleted', 'is not', 1)
        for (const [column, value] of Object.entries(where)) builder = builder.where(column, '=', value)
        return builder
      }),
      { cache: false },
    )
    return rows.map(raw => toRow(table, raw))
  }

  /**
   * One query per table whose result changes whenever a row is added, deleted, or any of its small columns
   * change: id, change time, deleted flag and the columns below. Evolu re-runs a loaded query after every local
   * write and after every sync and tells its subscribers when the result differs.
   *
   * The change time alone is not enough: Evolu merges per column, so an older edit from another device can win its
   * own column without moving the row's newest change time. Binary columns are left out (they are large and are
   * rewritten whole), and so is an observation's payload (a re-import writes the same values on every device).
   * A change only to those is picked up by the next refresh instead. An aggregate such as count/max is not used:
   * Evolu does not limit aggregates to the current owner, so another owner's writes would trigger it.
   */
  const changeProbe = (table: TableName) => {
    const columns = columnsOf(table).filter(c => (schema[table] as Record<string, string>)[c] !== 'bytes' && !(table === 'observation' && c === 'payload'))
    return query(q => q.selectFrom(table).select(['id', 'updatedAt', 'isDeleted', ...columns] as never))
  }

  /**
   * Each subscriber owns a set of attached probes. While a batch runs, probes are detached: Evolu re-runs every
   * loaded query after every write, which turns a large import into work proportional to rows x writes. When the
   * outermost batch ends they are attached again and every subscriber is told once.
   */
  interface Subscription { listener: () => void; detach: (() => void) | undefined }
  const subscriptions = new Set<Subscription>()
  let batchDepth = 0

  /** Starts following every table for one subscriber. Resolves once the probes are loaded and listening. */
  async function attach(subscription: Subscription) {
    let live = true
    const stops: (() => void)[] = []
    subscription.detach = () => { live = false; for (const stop of stops) stop(); stops.length = 0 }
    await Promise.all(tableNames.map(async table => {
      const probe = changeProbe(table)
      try {
        // Subscribing only receives updates for a query that has been loaded, so load it once first. A change made
        // while that load was pending would be missed, so after attaching, read once more and report a difference.
        const before = await db.loadQuery(probe, { cache: true })
        if (!live) return
        // Re-reading the query below makes Evolu notify its subscribers; that is our own read, not a change.
        let settled = false
        stops.push(db.subscribeQuery(probe)(() => { if (settled) subscription.listener() }))
        const after = await db.loadQuery(probe, { cache: false })
        settled = true
        if (live && JSON.stringify(after) !== JSON.stringify(before)) subscription.listener()
      } catch { /* a probe that cannot load just does not notify; screens still refresh on their next load */ }
    }))
  }

  return {
    subscribe(listener) {
      const subscription: Subscription = { listener, detach: undefined }
      subscriptions.add(subscription)
      if (batchDepth === 0) void attach(subscription)
      return () => {
        subscriptions.delete(subscription)
        subscription.detach?.()
        subscription.detach = undefined
      }
    },
    async batch<T>(work: () => Promise<T>): Promise<T> {
      if (batchDepth++ === 0) for (const subscription of subscriptions) { subscription.detach?.(); subscription.detach = undefined }
      try {
        return await work()
      } finally {
        if (--batchDepth === 0) {
          const resumed = [...subscriptions]
          // A database that never answers must not leave "Saving…" on screen for ever: give up waiting after a while
          // (the probes keep trying) and tell the subscribers anyway.
          await Promise.race([Promise.all(resumed.map(attach)), new Promise<void>(resolve => setTimeout(resolve, 10_000))])
          // Writes made while the probes were detached are invisible to them, so tell everyone once.
          for (const subscription of resumed) if (subscriptions.has(subscription)) subscription.listener()
        }
      }
    },
    async upsert(table, row) {
      const { id, ...columns } = row
      assertWritable(table, Object.keys(columns))
      const values = Object.fromEntries(Object.entries(columns).filter(([, v]) => v !== undefined))
      await mutate(callbacks => db.upsert(table, { id, ...values }, callbacks))
    },
    async softDelete(table, id) {
      assertWritable(table, [])
      await mutate(callbacks => db.update(table, { id, isDeleted: 1 }, callbacks))
    },
    async restore(table, id) {
      assertWritable(table, [])
      await mutate(callbacks => db.update(table, { id, isDeleted: 0 }, callbacks))
    },
    async get(table, id, options: ReadOptions = {}) {
      assertWritable(table, [])
      return (await select(table, { ...options, id }))[0]
    },
    async list(table, options = {}) {
      assertWritable(table, [])
      return select(table, options)
    },
  }
}
