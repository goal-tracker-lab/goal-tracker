import type { TableName } from './schema.ts'

export type Value = string | number | null | Uint8Array
export type Columns = Record<string, Value | undefined>
export type StoredRow = { id: string; isDeleted: boolean; updatedAt: number } & {
  [column: string]: Value | boolean | undefined
}
export interface ReadOptions { includeDeleted?: boolean }
export interface ListOptions extends ReadOptions { where?: Columns }

/**
 * The only thing the domain layer knows about persistence. Writes touch just the columns given, so
 * two devices editing different columns of one row both keep their change after sync.
 */
export interface Store {
  upsert(table: TableName, row: { id: string } & Columns): Promise<void>
  softDelete(table: TableName, id: string): Promise<void>
  /** Clears the deleted flag. A later restore beats an earlier delete, whichever device made it. */
  restore(table: TableName, id: string): Promise<void>
  get(table: TableName, id: string, options?: ReadOptions): Promise<StoredRow | undefined>
  list(table: TableName, options?: ListOptions): Promise<StoredRow[]>
  /**
   * Calls `listener` after the data may have changed, whether this device wrote it or a sync brought it in.
   * Calls can be coalesced and may be spurious; they never carry the change itself, a screen just reads
   * again. Returns the function that stops the notifications.
   */
  subscribe(listener: () => void): () => void
  /**
   * Runs `work` as one bulk operation (an import, a restore). Subscribers may be told about its writes only
   * once it ends instead of during it, which keeps large imports fast; they always hear about them by then,
   * whether `work` succeeds or fails. Batches can nest. Writes inside are applied as they are made, not undone
   * on failure.
   */
  batch<T>(work: () => Promise<T>): Promise<T>
}
