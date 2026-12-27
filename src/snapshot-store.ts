import type { TableName } from './schema.ts'
import type { Columns, ListOptions, ReadOptions, Store, StoredRow } from './store.ts'

/**
 * A read-only copy of some tables, loaded with one question each. Reading many rows one at a time asks the store
 * a question per row, which is slow with a real database; a screen that needs every run reads through this instead.
 * Asking for a table that was not loaded is an error, so a forgotten table cannot quietly return nothing.
 */
export async function loadSnapshotStore(source: Store, tables: readonly TableName[]): Promise<Store> {
  const rows = new Map<TableName, StoredRow[]>()
  const byId = new Map<TableName, Map<string, StoredRow>>()
  for (const table of tables) {
    const all = await source.list(table, { includeDeleted: true })
    rows.set(table, all)
    byId.set(table, new Map(all.map(r => [r.id, r])))
  }
  // Questions of the form "rows of this table where <column> = <value>" are answered from an index built on first use.
  const indexes = new Map<string, Map<unknown, StoredRow[]>>()
  const loaded = (table: TableName) => {
    const found = rows.get(table)
    if (!found) throw new Error(`The table ${table} was not loaded into this read-only copy.`)
    return found
  }
  const indexFor = (table: TableName, column: string) => {
    const key = table + '\0' + column
    let index = indexes.get(key)
    if (!index) {
      index = new Map()
      for (const row of loaded(table)) {
        const value = row[column]
        const bucket = index.get(value)
        if (bucket) bucket.push(row); else index.set(value, [row])
      }
      indexes.set(key, index)
    }
    return index
  }
  const readOnly = () => { throw new Error('This is a read-only copy; it cannot be written to.') }
  return {
    upsert: readOnly, softDelete: readOnly, restore: readOnly,
    batch: work => work(),
    subscribe: () => () => {},
    async get(table: TableName, id: string, options: ReadOptions = {}) {
      loaded(table)
      const row = byId.get(table)!.get(id)
      return row && (options.includeDeleted || !row.isDeleted) ? row : undefined
    },
    async list(table: TableName, options: ListOptions = {}) {
      const where = Object.entries(options.where ?? {}) as [string, Columns[string]][]
      const first = where[0]
      const candidates = first ? (indexFor(table, first[0]).get(first[1]) ?? []) : loaded(table)
      return candidates.filter(r => (options.includeDeleted || !r.isDeleted) && where.every(([c, v]) => r[c] === v))
    },
  }
}
