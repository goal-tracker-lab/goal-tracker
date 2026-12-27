import { describe, expect, it } from 'vitest'
import type { OwnerSecret } from '@evolu/common'
import { AppName, createAppOwner, createOwnerWebSocketTransport, createRun, RelayUrl } from '@evolu/common'
import { createEvolu } from '@evolu/common/local-first'
import { createEvoluDeps } from '@evolu/web'
import { evoluSchema } from '../../src/evolu/schema.ts'
import { createEvoluStore } from '../../src/evolu/store.ts'
import { newOwnerSecret } from '../../src/evolu/secret.ts'
import { openTracker, type Tracker } from '../../src/evolu/tracker.ts'

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
async function until(what: string, check: () => Promise<boolean>, ms = 30_000) {
  for (let waited = 0; waited <= ms; waited += 250) {
    if (await check()) return
    await sleep(250)
  }
  throw new Error(`Timed out waiting for ${what}`)
}
const goal = (title: string) => ({
  domain: 'running', title, metricKey: 'distance', direction: 'increase' as const, target: 100, unit: 'km', startDay: '2026-12-01',
})

/** A relay started with ALLOWED_OWNER_IDS = the owner of `guestSecret` only. */
export function runGuestListSuite(relayUrl: string, guestSecret: OwnerSecret, track: (t: Tracker) => Tracker) {
  const open = async (secret: OwnerSecret) => track(await openTracker({ secret, relayUrl, memoryOnly: true }))

  describe('Relay guest list (WebKit, our own relay)', () => {
    it('syncs the listed owner between two devices', async () => {
      const [a, b] = [await open(guestSecret), await open(guestSecret)]
      await a.domain.goals.create(goal('Listed'))
      await until('goal on the second device', async () => (await b.domain.goals.list()).length === 1)
    })

    it('does not sync an owner that is not on the list', async () => {
      const stranger = newOwnerSecret()
      const [a, b] = [await open(stranger), await open(stranger)]
      await a.domain.goals.create(goal('Not listed'))
      await sleep(5000)
      expect(await b.domain.goals.list()).toHaveLength(0)
    })

    it('keeps serving the listed owner after a stranger tried', async () => {
      const [a, b] = [await open(guestSecret), await open(guestSecret)]
      await a.domain.goals.create(goal('After the stranger'))
      await until('goals on the second device', async () => (await b.domain.goals.list()).length >= 1)
    })

    it('refuses writes for an owner that is not listed even on a connection that was admitted for a listed one', async () => {
      // The connection URL names the listed owner (so the upgrade check passes), but the data belongs to a stranger.
      const listed = createAppOwner(guestSecret)
      const stranger = createAppOwner(newOwnerSecret())
      const run = createRun(createEvoluDeps() as never) as any
      const open = async () => (await run.ok(createEvolu(evoluSchema as never, {
        appName: AppName.orThrow('GuestListSneak'), appOwner: stranger, transports: [], memoryOnly: true,
      }))) as any
      const [one, two] = [await open(), await open()]
      const sneak = createOwnerWebSocketTransport({ url: RelayUrl.orThrow(relayUrl), ownerId: listed.id })
      const unuse = [one, two].map(evolu => evolu.useOwner(stranger, { transports: [sneak] }) as () => void)
      try {
        const storeOne = createEvoluStore(one, evoluSchema)
        const storeTwo = createEvoluStore(two, evoluSchema)
        await storeOne.upsert('goal', { id: 'sneak'.padEnd(21, '_') + 'A', title: 'Written by a stranger', domain: 'running', metricKey: 'm', direction: 'increase', startDay: '2026-12-01', status: 'active' })
        await sleep(5000)
        expect(await storeTwo.list('goal')).toHaveLength(0)
      } finally {
        unuse.forEach(fn => fn())
        await one[Symbol.asyncDispose]()
        await two[Symbol.asyncDispose]()
      }
    })
  })
}
