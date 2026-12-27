import { runSnapshotSuite } from './contract/snapshot-suite.ts'
import { createMemoryPair } from '../src/memory-store.ts'

runSnapshotSuite('MemoryStore', async () => { const { a, b } = createMemoryPair(); return { from: a, to: b } })
