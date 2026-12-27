import { assertWritable, type TableName } from './schema.ts'
import type { ListOptions, ReadOptions, Store, StoredRow, Value, Columns } from './store.ts'

interface Stamp { ms: number; counter: number; node: string }
interface Cell { value: Value | boolean; stamp: Stamp }
type RowCells = Map<string, Cell>

const newer = (a: Stamp, b: Stamp) =>
  a.ms !== b.ms ? a.ms > b.ms : a.counter !== b.counter ? a.counter > b.counter : a.node > b.node

/**
 * Reference store: per-column last-write-wins with a hybrid logical clock, the same merge model the
 * Evolu adapter is verified against. Exists so domain rules are testable without a browser.
 */
export class MemoryStore implements Store {
  private readonly tables = new Map<string, Map<string, RowCells>>()
  private last: Stamp
  private readonly listeners = new Set<() => void>()

  private readonly node: string
  private readonly now: () => number

  // Plain fields rather than parameter properties, so Node can run this file without a transform step.
  constructor(node: string, now: () => number) {
    this.node = node
    this.now = now
    this.last = { ms: 0, counter: 0, node }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private batchDepth = 0
  private notifyAfterBatch = false

  async batch<T>(work: () => Promise<T>): Promise<T> {
    this.batchDepth++
    try {
      return await work()
    } finally {
      this.batchDepth--
      if (this.batchDepth === 0 && this.notifyAfterBatch) { this.notifyAfterBatch = false; this.notify() }
    }
  }

  private notify() {
    if (this.batchDepth > 0) { this.notifyAfterBatch = true; return }
    for (const listener of [...this.listeners]) listener()
  }

  private tick(): Stamp {
    const ms = Math.max(this.now(), this.last.ms)
    const counter = ms === this.last.ms ? this.last.counter + 1 : 0
    this.last = { ms, counter, node: this.node }
    return this.last
  }

  private cells(table: string, id: string, create: boolean): RowCells | undefined {
    assertWritable(table, [])
    let rows = this.tables.get(table)
    if (!rows) this.tables.set(table, (rows = new Map()))
    let row = rows.get(id)
    if (!row && create) rows.set(id, (row = new Map()))
    return row
  }

  async upsert(table: TableName, row: { id: string } & Columns): Promise<void> {
    const { id, ...columns } = row
    assertWritable(table, Object.keys(columns))
    const cells = this.cells(table, id, true)!
    const stamp = this.tick()
    for (const [column, value] of Object.entries(columns)) {
      if (value !== undefined) cells.set(column, { value, stamp })
    }
    this.notify()
  }

  async softDelete(table: TableName, id: string): Promise<void> {
    const cells = this.cells(table, id, true)!
    cells.set('isDeleted', { value: true, stamp: this.tick() })
    this.notify()
  }

  async restore(table: TableName, id: string): Promise<void> {
    const cells = this.cells(table, id, true)!
    cells.set('isDeleted', { value: false, stamp: this.tick() })
    this.notify()
  }

  private toRow(id: string, cells: RowCells): StoredRow {
    const out: StoredRow = { id, isDeleted: false, updatedAt: 0 }
    for (const [column, { value, stamp }] of cells) {
      if (column === 'isDeleted') out.isDeleted = value === true
      else out[column] = value
      out.updatedAt = Math.max(out.updatedAt, stamp.ms)
    }
    return out
  }

  async get(table: TableName, id: string, options: ReadOptions = {}): Promise<StoredRow | undefined> {
    const cells = this.cells(table, id, false)
    if (!cells) return undefined
    const row = this.toRow(id, cells)
    return row.isDeleted && !options.includeDeleted ? undefined : row
  }

  async list(table: TableName, options: ListOptions = {}): Promise<StoredRow[]> {
    this.cells(table, '', false)
    const rows = [...(this.tables.get(table) ?? [])].map(([id, cells]) => this.toRow(id, cells))
    return rows.filter(row =>
      (options.includeDeleted || !row.isDeleted) &&
      Object.entries(options.where ?? {}).every(([column, value]) => row[column] === value))
  }

  /** Take every cell from `other` whose stamp is newer, and move this clock past everything seen. */
  mergeFrom(other: MemoryStore): void {
    let changed = false
    for (const [table, rows] of other.tables) {
      for (const [id, theirs] of rows) {
        const mine = this.cells(table, id, true)!
        for (const [column, cell] of theirs) {
          const existing = mine.get(column)
          if (!existing || newer(cell.stamp, existing.stamp)) { mine.set(column, { value: cell.value, stamp: cell.stamp }); changed = true }
          if (newer(cell.stamp, this.last)) this.last = { ...cell.stamp, node: this.node }
        }
      }
    }
    if (changed) this.notify()
  }
}

/** Two replicas on one controllable clock; they only exchange data when sync() is called. */
export function createMemoryPair() {
  let time = 1_000_000
  const a = new MemoryStore('a', () => time)
  const b = new MemoryStore('b', () => time)
  return {
    a, b,
    sync: async () => { a.mergeFrom(b); b.mergeFrom(a) },
    pause: async (ms: number) => { time += ms },
  }
}
