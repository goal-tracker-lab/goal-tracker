import { runStoreContract } from './contract/store-contract.ts'
import { createMemoryPair } from '../src/memory-store.ts'

runStoreContract('MemoryStore', async () => createMemoryPair())
