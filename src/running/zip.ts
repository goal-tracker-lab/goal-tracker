export const maxXmlBytes = 3 * 1024 ** 3
export type XmlSource = () => ReadableStream<Uint8Array>

interface Entry { name: string; flags: number; method: number; packed: number; raw: number; local: number }

/**
 * Finds the main XML of an Apple Health export, given either the XML itself or the ZIP that Health produces.
 * Only the central directory is read (local headers may leave sizes blank), and the entry is streamed.
 * ZIP64, encryption and compression other than stored/deflate are refused with a message that says what to do.
 */
export async function appleXmlSource(file: Blob): Promise<XmlSource> {
  const header = new Uint8Array(await file.slice(0, 4).arrayBuffer())
  if (header[0] !== 0x50 || header[1] !== 0x4b) {
    if (file.size > maxXmlBytes) throw new Error('Apple Health XML exceeds the 3 GiB import limit.')
    return () => file.stream()
  }
  const tailAt = Math.max(0, file.size - 65_557)
  const tail = new DataView(await file.slice(tailAt).arrayBuffer())
  let footer = tail.byteLength - 22
  for (; footer >= 0; footer--) {
    if (tail.getUint32(footer, true) === 0x06054b50 && footer + 22 + tail.getUint16(footer + 20, true) === tail.byteLength) break
  }
  if (footer < 0) throw new Error('The ZIP directory is missing or damaged.')
  const entries = tail.getUint16(footer + 10, true)
  const size = tail.getUint32(footer + 12, true)
  const offset = tail.getUint32(footer + 16, true)
  if (tail.getUint32(footer + 4, true) !== 0 || entries === 0xffff || tail.getUint16(footer + 8, true) !== entries ||
      size > 8 * 1024 ** 2 || offset + size > tailAt + footer) {
    throw new Error('This ZIP layout is unsupported. Extract the Apple Health XML file and select it directly.')
  }
  const directory = new DataView(await file.slice(offset, offset + size).arrayBuffer())
  const candidates: Entry[] = []
  let index = 0
  for (let item = 0; item < entries; item++) {
    if (index + 46 > size || directory.getUint32(index, true) !== 0x02014b50) throw new Error('The ZIP directory entry is invalid.')
    const nameLength = directory.getUint16(index + 28, true)
    const next = index + 46 + nameLength + directory.getUint16(index + 30, true) + directory.getUint16(index + 32, true)
    if (next > size) throw new Error('The ZIP entry is truncated.')
    const name = new TextDecoder().decode(new Uint8Array(directory.buffer, index + 46, nameLength)).split('/').pop() ?? ''
    if (/\.xml$/i.test(name) && !/(?:^|[_-])cda/i.test(name) && !name.startsWith('._')) {
      candidates.push({
        name, flags: directory.getUint16(index + 8, true), method: directory.getUint16(index + 10, true),
        packed: directory.getUint32(index + 20, true), raw: directory.getUint32(index + 24, true), local: directory.getUint32(index + 42, true),
      })
    }
    index = next
  }
  const explicit = candidates.filter(c => c.name.toLowerCase() === 'export.xml')
  const choices = explicit.length ? explicit : candidates
  if (choices.length !== 1) throw new Error('Select the main Apple Health XML file from inside the ZIP.')
  const entry = choices[0]!
  if (entry.raw > maxXmlBytes || entry.local + 30 > offset || entry.flags & 1 || ![0, 8].includes(entry.method)) {
    throw new Error('This ZIP entry is too large, encrypted or uses unsupported compression.')
  }
  const local = new DataView(await file.slice(entry.local, entry.local + 30).arrayBuffer())
  if (local.getUint32(0, true) !== 0x04034b50 || local.getUint16(8, true) !== entry.method) throw new Error('The ZIP file header is invalid.')
  const start = entry.local + 30 + local.getUint16(26, true) + local.getUint16(28, true)
  if (start + entry.packed > offset) throw new Error('The ZIP entry extends beyond the archive data.')
  const contents = file.slice(start, start + entry.packed)
  return () => (entry.method === 0 ? contents.stream() : contents.stream().pipeThrough(new DecompressionStream('deflate-raw')))
}
