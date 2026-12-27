import { describe, expect, it } from 'vitest'
import type { OwnerSecret } from '@evolu/common'
import { openTracker, type Tracker } from '../../src/evolu/tracker.ts'

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
async function until(what: string, check: () => Promise<boolean>, ms = 90_000) {
  for (let waited = 0; waited <= ms; waited += 500) {
    if (await check()) return
    await sleep(500)
  }
  throw new Error(`Timed out waiting for ${what}`)
}
const goal = (title: string) => ({
  domain: 'running', title, metricKey: 'distance', direction: 'increase' as const, target: 100, unit: 'km', startDay: '2026-12-01',
})
const titles = async (t: Tracker) => (await t.domain.goals.list()).map(g => g.title).sort()

/**
 * The relay only forwards and stores copies; every device keeps everything. So a relay that loses its disk
 * (a free host with no persistent volume, or a rebuilt server) should be refilled by the devices.
 */
export function runLostRelaySuite(
  relayUrl: string, secret: OwnerSecret, track: (t: Tracker) => Tracker, wipeRelay: () => Promise<void>,
) {
  const open = async () => track(await openTracker({ secret, relayUrl, memoryOnly: true }))

  describe('Relay that loses its data (WebKit)', () => {
    it('is refilled by the devices, so a device that joins afterwards gets everything', async () => {
      const [a, b] = [await open(), await open()]
      await a.domain.goals.create(goal('Before the wipe'))
      await until('goal on the second device', async () => (await titles(b)).length === 1)

      await wipeRelay()
      await a.domain.goals.create(goal('After the wipe'))
      await until('both devices to hold both goals', async () =>
        (await titles(a)).length === 2 && (await titles(b)).length === 2)

      const fresh = await open()
      await until('a new device to receive everything from the refilled relay', async () => (await titles(fresh)).length === 2)
      expect(await titles(fresh)).toEqual(['After the wipe', 'Before the wipe'])
      // Devices still online would refill the relay again in the next test and hide what it checks.
      await Promise.all([a, b, fresh].map(device => device.close()))
    })

    it('is refilled even when the only data is on a device that was offline during the wipe', async () => {
      const a = await open()
      await a.domain.goals.create(goal('Only on the first device'))
      a.disconnect()
      await sleep(1000)
      await wipeRelay()
      const b = await open()
      await sleep(2000)
      expect((await titles(b)).includes('Only on the first device')).toBe(false)
      a.connect()
      await until('the offline device to refill the relay', async () => (await titles(b)).includes('Only on the first device'))
    })
  })
}
