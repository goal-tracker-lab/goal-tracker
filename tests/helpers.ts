import { createDomain } from '../src/domain.ts'
import { createIdFactory } from '../src/ids.ts'
import { createMemoryPair } from '../src/memory-store.ts'

const secret = new Uint8Array(32).fill(7)

/** Two devices sharing one owner secret, each with its own domain facade; ids come from a counter. */
export function twoDevices(options: { chunkSize?: number } = {}) {
  const pair = createMemoryPair()
  let n = 0
  const make = (store: typeof pair.a, tag: string) =>
    createDomain({ store, ids: createIdFactory(secret), newId: () => `${tag}-id-${++n}`.padEnd(22, '_') }, options)
  return { ...pair, A: make(pair.a, 'a'), B: make(pair.b, 'b') }
}
