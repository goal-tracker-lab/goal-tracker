import type { RunBatch } from '../../running/batch.ts'
import { parseApple } from '../../running/apple.ts'
import { parseHae } from '../../running/hae.ts'
import { validDay } from '../../running/parse.ts'

const maxJsonBytes = 200 * 1024 * 1024

/**
 * Reads a file the user picked, by what it contains rather than what it is called: a Health Auto Export JSON
 * file, or an Apple Health export (the XML, or the ZIP that Health produces). Runs in a worker for big files.
 */
export async function parseFile(file: Blob, options: { since?: string; progress?: (message: string) => void } = {}): Promise<RunBatch> {
  if (file.size === 0) throw new Error('That file is empty.')
  // Days are compared as text, so anything but a real YYYY-MM-DD would silently keep or drop the wrong runs.
  if (options.since !== undefined && options.since !== '' && !validDay(options.since)) throw new Error('Choose a real date for "only runs from", or leave it empty.')
  const head = new Uint8Array(await file.slice(0, 64).arrayBuffer())
  const text = new TextDecoder().decode(head).trimStart()
  if (head[0] === 0x50 && head[1] === 0x4b) return parseApple(file, options.since ?? '', options.progress)
  if (text.startsWith('{')) {
    // The whole file is read into memory as text and parsed; a phone cannot do that for something enormous.
    if (file.size > maxJsonBytes) throw new Error(`That JSON file is too large to read here (over ${maxJsonBytes / 1024 / 1024} MB). Export a shorter date range.`)
    let value: unknown
    try { value = JSON.parse(await file.text()) } catch { throw new Error('That file is not complete JSON (it may have been cut short while exporting).') }
    return parseHae(value, options.since ?? '')
  }
  if (text.startsWith('<')) return parseApple(file, options.since ?? '', options.progress)
  throw new Error('That file is not a Health Auto Export JSON file or an Apple Health export (export.zip or export.xml).')
}
