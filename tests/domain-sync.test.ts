import { runDomainSyncSuite } from './contract/domain-sync-suite.ts'
import { createMemoryPair } from '../src/memory-store.ts'

runDomainSyncSuite('MemoryStore', async () => createMemoryPair())
