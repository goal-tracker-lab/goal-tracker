import { deflateRawSync } from 'node:zlib'
import { assembleZip } from './zip-core.ts'

export interface ZipEntry { name: string; data: string | Uint8Array; method?: 0 | 8; flags?: number }

/** Builds a minimal valid ZIP archive (no ZIP64) for tests. */
export function makeZip(entries: ZipEntry[]): Uint8Array {
  const text = new TextEncoder()
  return assembleZip(entries.map(e => {
    const raw = typeof e.data === 'string' ? text.encode(e.data) : e.data
    const method = e.method ?? 8
    return { name: e.name, raw, method, packed: method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw, ...(e.flags === undefined ? {} : { flags: e.flags }) }
  }))
}
