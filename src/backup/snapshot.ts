import { sha256 } from '@noble/hashes/sha2.js'
import { columnsOf, schema, tableNames, type TableName } from '../schema.ts'
import type { Store, Value } from '../store.ts'

/**
 * A whole-store copy as plain JSON: the way out if the sync service or this app is ever abandoned, a
 * backup that does not depend on any server, and a way to seed a new device. Written in terms of the Store
 * interface, so it works with every Store.
 */
export interface Snapshot {
  format: 'goal-tracker-snapshot'
  formatVersion: 1
  exportedAt: string
  /** The owner the data belonged to, when known. Advisory (not covered by the checksum): lets a restore warn about a backup from another owner. */
  ownerId?: string
  /** SHA-256 over the serialised `tables`, to catch truncation and hand edits. */
  checksum: string
  tables: Record<string, SnapshotRow[]>
}
export interface SnapshotRow {
  id: string
  isDeleted: boolean
  columns: Record<string, string | number | { $bytes: string }>
}

const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
const checksumOf = (tables: Snapshot['tables']) => hex(sha256(new TextEncoder().encode(JSON.stringify(tables))))

function toBase64(bytes: Uint8Array) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}
const fromBase64 = (text: string) => Uint8Array.from(atob(text), c => c.charCodeAt(0))

export async function exportSnapshot(store: Store, options: { now?: () => Date; ownerId?: string } = {}): Promise<Snapshot> {
  const tables: Snapshot['tables'] = {}
  for (const table of tableNames) {
    const rows = await store.list(table, { includeDeleted: true })
    tables[table] = rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map(row => {
      const columns: SnapshotRow['columns'] = {}
      for (const column of columnsOf(table)) {
        const value = row[column]
        if (value === undefined || value === null) continue
        columns[column] = value instanceof Uint8Array ? { $bytes: toBase64(value) } : (value as string | number)
      }
      return { id: row.id, isDeleted: row.isDeleted, columns }
    })
  }
  return {
    format: 'goal-tracker-snapshot', formatVersion: 1, exportedAt: (options.now?.() ?? new Date()).toISOString(),
    checksum: checksumOf(tables), tables, ...(options.ownerId === undefined ? {} : { ownerId: options.ownerId }),
  }
}

export const serializeSnapshot = (snapshot: Snapshot) => JSON.stringify(snapshot)

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Reads snapshot text and checks it is whole and untouched. Throws a message the user can act on. */
export function parseSnapshot(text: string): Snapshot {
  let value: unknown
  try { value = JSON.parse(text) } catch { throw new Error('This file is not a valid snapshot: it is not complete JSON (it may be cut short).') }
  if (!isRecord(value) || value.format !== 'goal-tracker-snapshot' || !isRecord(value.tables)) throw new Error('This file is not a goal tracker snapshot.')
  if (value.formatVersion !== 1) throw new Error(`This snapshot uses format ${String(value.formatVersion)}; this app reads format 1. Update the app.`)
  if (value.ownerId !== undefined && typeof value.ownerId !== 'string') throw new Error('This snapshot has an invalid owner id.')
  const snapshot = value as unknown as Snapshot
  if (checksumOf(snapshot.tables) !== snapshot.checksum) throw new Error('This snapshot fails its checksum: it was edited or damaged.')
  return snapshot
}

export interface ImportResult { written: number; skipped: number }

const canonicalId = /^[A-Za-z0-9_-]{21}[AQgw]$/
const base64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

/** Throws before writing anything if the snapshot is malformed or has a table or column this app does not know. */
function validate(snapshot: Snapshot) {
  for (const [table, rows] of Object.entries(snapshot.tables)) {
    if (!Object.hasOwn(schema, table)) throw new Error(`The snapshot has a table "${table}" this app does not know; it was made by a newer version. Update the app.`)
    if (!Array.isArray(rows)) throw new Error(`The snapshot's ${table} is not a list of rows.`)
    const known = schema[table as TableName] as Record<string, string>
    for (const row of rows as unknown[]) {
      if (!isRecord(row)) throw new Error(`The snapshot has a ${table} row that is not an object.`)
      if (typeof row.id !== 'string' || !canonicalId.test(row.id)) throw new Error(`The snapshot has a ${table} row with an invalid id.`)
      if (typeof row.isDeleted !== 'boolean') throw new Error(`The snapshot has a ${table} row whose isDeleted is not true or false.`)
      if (!isRecord(row.columns)) throw new Error(`The snapshot has a ${table} row without columns.`)
      for (const [column, value] of Object.entries(row.columns)) {
        const kind = Object.hasOwn(known, column) ? known[column] : undefined
        if (!kind) throw new Error(`The snapshot has a column "${column}" on ${table} this app does not know; it was made by a newer version. Update the app.`)
        const ok = kind === 'text' ? typeof value === 'string' : kind === 'number' ? typeof value === 'number' && Number.isFinite(value)
          : isRecord(value) && typeof value.$bytes === 'string' && base64.test(value.$bytes)
        if (!ok) throw new Error(`The snapshot has a bad ${kind === 'bytes' ? 'base64 ' : ''}${kind} value for ${table}.${column}.`)
        // An observation's payload is read back as JSON everywhere; a value that is not would make every list of observations fail.
        if (table === 'observation' && column === 'payload') {
          try { JSON.parse(value as string) } catch { throw new Error('The snapshot has an observation whose payload is not valid JSON.') }
        }
      }
    }
  }
}

/**
 * Writes a snapshot into a store. By default rows the store already has are left alone (restoring onto a
 * device that has since changed); `overwrite` replaces their columns and deleted state, which is a restore.
 */
export async function importSnapshot(store: Store, snapshot: Snapshot, options: { mode?: 'missing' | 'overwrite' } = {}): Promise<ImportResult> {
  validate(snapshot)
  const overwrite = options.mode === 'overwrite'
  const result: ImportResult = { written: 0, skipped: 0 }
  for (const table of tableNames) {
    for (const row of snapshot.tables[table] ?? []) {
      const existing = await store.get(table, row.id, { includeDeleted: true })
      if (existing && !overwrite) { result.skipped++; continue }
      const columns: Record<string, Value> = {}
      // A restore makes the row match the snapshot exactly, so columns the snapshot leaves empty are cleared too.
      if (overwrite) for (const column of columnsOf(table)) columns[column] = null
      for (const [column, value] of Object.entries(row.columns)) columns[column] = typeof value === 'object' ? fromBase64(value.$bytes) : value
      if (existing && sameRow(existing, row, columns)) { result.skipped++; continue }
      await store.upsert(table, { id: row.id, ...columns })
      if (row.isDeleted) await store.softDelete(table, row.id)
      else if (existing?.isDeleted) await store.restore(table, row.id)
      result.written++
    }
  }
  return result
}

function sameRow(existing: { isDeleted: boolean; [k: string]: unknown }, row: SnapshotRow, columns: Record<string, Value>) {
  if (existing.isDeleted !== row.isDeleted) return false
  return Object.entries(columns).every(([k, v]) => v instanceof Uint8Array
    ? existing[k] instanceof Uint8Array && (existing[k] as Uint8Array).length === v.length && v.every((b, i) => (existing[k] as Uint8Array)[i] === b)
    : (existing[k] ?? null) === v)
}
