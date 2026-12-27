/** `packed` is the entry's bytes as stored in the archive (already deflated when method is 8). */
export interface PackedEntry { name: string; raw: Uint8Array; packed: Uint8Array; method: 0 | 8; flags?: number }

const crc32 = (bytes: Uint8Array) => {
  let crc = ~0
  for (const byte of bytes) {
    crc ^= byte
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return ~crc >>> 0
}

/** Assembles a minimal valid ZIP archive (no ZIP64) from entries that are already packed. */
export function assembleZip(entries: PackedEntry[]): Uint8Array {
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  const text = new TextEncoder()
  for (const entry of entries) {
    const { raw, packed, method } = entry
    const name = text.encode(entry.name)
    const local = new Uint8Array(30 + name.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, entry.flags ?? 0, true); lv.setUint16(8, method, true)
    lv.setUint32(14, crc32(raw), true); lv.setUint32(18, packed.length, true); lv.setUint32(22, raw.length, true); lv.setUint16(26, name.length, true)
    local.set(name, 30)
    const dir = new Uint8Array(46 + name.length)
    const dv = new DataView(dir.buffer)
    dv.setUint32(0, 0x02014b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 20, true); dv.setUint16(8, entry.flags ?? 0, true); dv.setUint16(10, method, true)
    dv.setUint32(16, crc32(raw), true); dv.setUint32(20, packed.length, true); dv.setUint32(24, raw.length, true); dv.setUint16(28, name.length, true)
    dv.setUint32(42, offset, true)
    dir.set(name, 46)
    parts.push(local, packed)
    central.push(dir)
    offset += local.length + packed.length
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true)
  ev.setUint32(12, centralSize, true); ev.setUint32(16, offset, true)
  const all = [...parts, ...central, end]
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of all) { out.set(p, at); at += p.length }
  return out
}
