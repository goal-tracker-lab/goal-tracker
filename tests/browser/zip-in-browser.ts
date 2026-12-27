import { assembleZip } from '../running/zip-core.ts'

/** A zip of one export.xml, deflated by this browser's own CompressionStream. */
export async function zipInBrowser(xml: string): Promise<Blob> {
  const raw = new TextEncoder().encode(xml)
  const packed = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())
  return new Blob([assembleZip([{ name: 'apple_health_export/export.xml', raw, packed, method: 8 }]) as BlobPart])
}
