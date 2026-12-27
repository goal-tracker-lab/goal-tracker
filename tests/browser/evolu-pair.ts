import {
  AppName, createAppOwner, createOwnerSecret, createOwnerWebSocketTransport, createRandomBytes, createRun, RelayUrl,
} from '@evolu/common'
import { createEvolu } from '@evolu/common/local-first'
import { createEvoluDeps } from '@evolu/web'
import { evoluSchema } from '../../src/evolu/schema.ts'
import { createEvoluStore } from '../../src/evolu/store.ts'
import { tableNames } from '../../src/schema.ts'
import type { Store } from '../../src/store.ts'
import type { DevicePair } from '../contract/store-contract.ts'

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const run = createRun(createEvoluDeps() as never) as any

/** Everything a store holds, as a comparable string. updatedAt is left out: it is bookkeeping, not state. */
async function fingerprint(store: Store) {
  const all: unknown[] = []
  for (const table of tableNames) {
    const rows = await store.list(table, { includeDeleted: true })
    for (const { updatedAt: _ignored, ...row } of rows) all.push([table, row])
  }
  return JSON.stringify(all.sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))))
}

/**
 * Two Evolu instances for one owner, each with its own in-memory database. They only exchange data
 * through the relay while sync() has them attached to it, so offline divergence is real.
 */
export async function createEvoluPair(relayUrl: string): Promise<DevicePair & { dispose(): Promise<void> }> {
  const owner = createAppOwner(createOwnerSecret({ randomBytes: createRandomBytes() }))
  const transport = createOwnerWebSocketTransport({ url: RelayUrl.orThrow(relayUrl), ownerId: owner.id })
  const open = async () =>
    (await run.ok(createEvolu(evoluSchema as never, {
      appName: AppName.orThrow('GoalTrackerContract'),
      appOwner: owner,
      transports: [],
      memoryOnly: true,
    }))) as any
  const [evoluA, evoluB] = [await open(), await open()]
  const a = createEvoluStore(evoluA, evoluSchema)
  const b = createEvoluStore(evoluB, evoluSchema)

  return {
    a,
    b,
    pause: sleep,
    async sync() {
      const unuse = [evoluA, evoluB].map(evolu => evolu.useOwner(owner, { transports: [transport] }) as () => void)
      try {
        let stable = 0
        for (let waited = 0; stable < 4; waited += 250) {
          if (waited > 30_000) throw new Error('sync did not converge within 30s')
          await sleep(250)
          stable = (await fingerprint(a)) === (await fingerprint(b)) ? stable + 1 : 0
        }
      } finally {
        unuse.forEach(fn => fn())
      }
    },
    async dispose() {
      await evoluA[Symbol.asyncDispose]()
      await evoluB[Symbol.asyncDispose]()
    },
  }
}
