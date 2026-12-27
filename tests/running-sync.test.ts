import { runRunningSyncSuite } from './contract/running-sync-suite.ts'
import { createMemoryPair } from '../src/memory-store.ts'

runRunningSyncSuite('MemoryStore', async () => createMemoryPair())
