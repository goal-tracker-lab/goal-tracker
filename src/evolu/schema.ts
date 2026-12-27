import { Uint8Array as EvoluBytes, FiniteNumber, String as EvoluString, id, nullOr } from '@evolu/common'
import { schema, type ColumnKind } from '../schema.ts'

const columnTypes = {
  text: nullOr(EvoluString),
  number: nullOr(FiniteNumber),
  bytes: nullOr(EvoluBytes),
} satisfies Record<ColumnKind, unknown>

const capitalize = (s: string) => s[0]!.toUpperCase() + s.slice(1)

/**
 * The Evolu database schema, derived from the shared schema. Every domain column is nullable so a
 * write can carry just the columns it changes and each column merges on its own.
 */
export const evoluSchema = Object.fromEntries(
  Object.entries(schema).map(([table, columns]) => [
    table,
    {
      // Evolu types table ids by literal name; this schema is built dynamically, so that check is bypassed.
      id: id(capitalize(table) as never),
      ...Object.fromEntries(Object.entries(columns).map(([name, kind]) => [name, columnTypes[kind]])),
    },
  ]),
)
