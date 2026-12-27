import type { RunBatch } from '../../running/batch.ts'

/** Parses a file in a worker so the screen stays responsive; resolves with the batch or rejects with a sentence. */
export function parseInWorker(file: File, since: string, onProgress: (message: string) => void): Promise<RunBatch> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./import.worker.ts', import.meta.url), { type: 'module' })
    const finish = () => worker.terminate()
    worker.onmessage = (event: MessageEvent<{ type: string; message?: string; batch?: RunBatch }>) => {
      const data = event.data
      if (data.type === 'progress') onProgress(data.message ?? '')
      else if (data.type === 'done') { finish(); resolve(data.batch!) }
      else { finish(); reject(new Error(data.message ?? 'That file could not be read.')) }
    }
    worker.onerror = () => { finish(); reject(new Error('That file could not be read.')) }
    worker.postMessage({ file, since })
  })
}
