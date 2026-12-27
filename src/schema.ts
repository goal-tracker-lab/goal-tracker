export type ColumnKind = 'text' | 'number' | 'bytes'

/**
 * Table -> column -> kind. The single source of truth: both stores validate writes against it and
 * the Evolu adapter derives its database schema from it. Every row also has id, isDeleted and updatedAt.
 */
export const schema = {
  goal: { domain: 'text', title: 'text', metricKey: 'text', direction: 'text', target: 'number', unit: 'text', startDay: 'text', endDay: 'text', status: 'text' },
  plan: { goalId: 'text', title: 'text', startDay: 'text' },
  slot: { planId: 'text', position: 'text', title: 'text', detail: 'text', scheduledDay: 'text', optional: 'number', doneAt: 'text' },
  observation: { domain: 'text', kind: 'text', occurredAt: 'text', day: 'text', source: 'text', payload: 'text', seriesChunks: 'number', seriesDigest: 'text' },
  seriesChunk: { observationId: 'text', seq: 'number', bytes: 'bytes' },
  annotation: { observationId: 'text', key: 'text', value: 'text' },
  link: { slotId: 'text', observationId: 'text' },
  meta: { value: 'text' },
} as const satisfies Record<string, Record<string, ColumnKind>>

export type TableName = keyof typeof schema

export const tableNames = Object.keys(schema) as TableName[]
export const columnsOf = (table: TableName): string[] => Object.keys(schema[table])

/** Throws for a table or column the schema does not define. Shared by every Store implementation. */
export function assertWritable(table: string, columns: readonly string[]): asserts table is TableName {
  if (!Object.hasOwn(schema, table)) throw new Error(`Unknown table: ${table}`)
  const known = columnsOf(table as TableName)
  for (const column of columns) {
    if (!known.includes(column)) throw new Error(`Unknown column "${column}" on table ${table}`)
  }
}
