/// <reference lib="webworker" />
import { parseFile } from './parse-file.ts'

// Parses a chosen file off the main thread: an Apple Health export can be hundreds of megabytes.
self.onmessage = async (event: MessageEvent<{ file: Blob; since: string }>) => {
  try {
    const batch = await parseFile(event.data.file, {
      since: event.data.since,
      progress: message => self.postMessage({ type: 'progress', message }),
    })
    self.postMessage({ type: 'done', batch })
  } catch (error) {
    self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}
