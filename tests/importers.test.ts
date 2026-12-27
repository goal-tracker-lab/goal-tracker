import { runImportersSuite } from './contract/importers-suite.ts'
import { createMemoryPair } from '../src/memory-store.ts'
import { makeZip } from './running/zip-helper.ts'

runImportersSuite('MemoryStore', async () => createMemoryPair().a,
  async xml => new Blob([makeZip([{ name: 'apple_health_export/export.xml', data: xml }]) as BlobPart]))
