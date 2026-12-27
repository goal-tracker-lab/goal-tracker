import { describe, expect, it } from 'vitest'
import { newOwnerSecret, parseMnemonic } from '../../src/evolu/secret.ts'
import { openTracker, type Tracker } from '../../src/evolu/tracker.ts'
import { importSnapshot, parseSnapshot } from '../../src/backup/snapshot.ts'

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
const run = (sourceKey: string) => ({
  domain: 'running', kind: 'run', sourceKey, occurredAt: '2026-12-01T07:00:00Z', day: '2026-12-01', source: 'test', payload: { km: 5 },
})

/** Pairing a second device with the first through the recovery phrase, over a real relay. */
export function runPairingSuite(name: string, relayUrl: string, track: (t: Tracker) => Tracker) {
  const open = async (secret = newOwnerSecret(), extra: { relayUrl?: string } = { relayUrl }) =>
    track(await openTracker({ secret, memoryOnly: true, ...extra }))

  describe(`Pairing devices: ${name}`, () => {
    it('gives a device restored from the recovery phrase the first device\'s data', async () => {
      const first = await open()
      await first.domain.goals.create(goal('Run 100 km'))
      await first.domain.observations.import(run('file-1'))

      const second = await open(parseMnemonic(first.recoveryPhrase()))
      expect(second.ownerId).toBe(first.ownerId)
      await until('goal on the second device', async () => (await second.domain.goals.list()).length === 1)
      await until('run on the second device', async () => (await second.domain.observations.list('running')).length === 1)
      expect((await second.domain.goals.list())[0]!.title).toBe('Run 100 km')
    })

    it('uses the same row ids on both devices, so importing the same file twice makes one run', async () => {
      const first = await open()
      const second = await open(parseMnemonic(first.recoveryPhrase()))
      expect(second.domain.observations.idFor('running', 'file-1')).toBe(first.domain.observations.idFor('running', 'file-1'))
      await first.domain.observations.import(run('file-1'))
      await second.domain.observations.import(run('file-1'))
      await until('both devices to agree on one run', async () =>
        (await first.domain.observations.list('running')).length === 1 && (await second.domain.observations.list('running')).length === 1)
      await sleep(1500)
      expect(await first.domain.observations.list('running')).toHaveLength(1)
      expect(await second.domain.observations.list('running')).toHaveLength(1)
    })

    it('carries changes made on the second device back to the first', async () => {
      const first = await open()
      const second = await open(parseMnemonic(first.recoveryPhrase()))
      await second.domain.goals.create(goal('Added on the second device'))
      await until('goal on the first device', async () => (await first.domain.goals.list()).length === 1)
      expect((await first.domain.goals.list())[0]!.title).toBe('Added on the second device')
    })

    it('shows nothing to a device with a different recovery phrase', async () => {
      const first = await open()
      await first.domain.goals.create(goal('Private'))
      const stranger = await open()
      expect(stranger.ownerId === first.ownerId).toBe(false)
      await sleep(3000)
      expect(await stranger.domain.goals.list()).toHaveLength(0)
    })

    it('keeps working offline and catches up once connected', async () => {
      const first = await open()
      const second = await open(parseMnemonic(first.recoveryPhrase()))
      second.disconnect()
      await second.domain.goals.create(goal('Made offline'))
      expect(await second.domain.goals.list()).toHaveLength(1)
      await sleep(1500)
      expect(await first.domain.goals.list()).toHaveLength(0)
      second.connect()
      await until('goal made offline to arrive', async () => (await first.domain.goals.list()).length === 1)
    })

    it('restores a backup file into a fresh device that has no relay', async () => {
      const first = await open()
      await first.domain.goals.create(goal('Backed up'))
      await first.domain.observations.import(run('file-1'))
      const text = await first.backup()

      const fresh = await open(parseMnemonic(first.recoveryPhrase()), {})
      await importSnapshot(fresh.store, parseSnapshot(text))
      expect((await fresh.domain.goals.list()).map(g => g.title)).toEqual(['Backed up'])
      expect(await fresh.domain.observations.list('running')).toHaveLength(1)
    })

    it('deletes this device\'s data without touching the other device', async () => {
      const first = await open()
      let deleted = false
      const second = track(await openTracker({
        secret: parseMnemonic(first.recoveryPhrase()), relayUrl, memoryOnly: true, onDatabaseDeleted: () => { deleted = true },
      }))
      await first.domain.goals.create(goal('Kept elsewhere'))
      await until('goal on the second device', async () => (await second.domain.goals.list()).length === 1)
      await second.deleteLocalData()
      expect(deleted).toBe(true)
      expect(await first.domain.goals.list()).toHaveLength(1)
    })

    it('accepts a relay address typed without the trailing slash', async () => {
      const first = await open(newOwnerSecret(), { relayUrl: relayUrl.replace(/\/$/, '') })
      const second = await open(parseMnemonic(first.recoveryPhrase()), { relayUrl: relayUrl.replace(/\/$/, '').toUpperCase().replace('WS://', 'ws://') })
      await first.domain.goals.create(goal('Typed loosely'))
      await until('goal over a loosely typed address', async () => (await second.domain.goals.list()).length === 1)
    })

    it('explains a relay address that is not usable, before opening any database', async () => {
      await expect(openTracker({ secret: newOwnerSecret(), relayUrl: 'https://example.com', memoryOnly: true })).rejects.toThrow(/relay address/i)
      await expect(openTracker({ secret: newOwnerSecret(), relayUrl: 'not a url', memoryOnly: true })).rejects.toThrow(/relay address/i)
    })
  })
}
