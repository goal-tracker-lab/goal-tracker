import { describe, expect, it } from 'vitest'
import type { Store } from '../../src/store.ts'

/** Two devices that stay apart until sync() is called. pause() lets later writes carry later clocks. */
/**
 * Evolu only accepts canonical 22-character base64url ids (16 bytes), so the contract uses ids of that shape:
 * the last character must be one of A, Q, g, w. Names can be up to 21 characters.
 */
const id = (name: string) => name.padEnd(21, '_') + 'A'

export interface DevicePair {
  a: Store
  b: Store
  sync(): Promise<void>
  pause(ms: number): Promise<void>
}

export function runStoreContract(name: string, makePair: () => Promise<DevicePair>) {
  describe(`Store contract: ${name}`, () => {
    it('stores only the columns it is given and reads them back', async () => {
      const { a } = await makePair()
      await a.upsert('goal', { id: id('g1'), title: 'Run 10k', domain: 'running' })
      const row = await a.get('goal', id('g1'))
      expect(row).toMatchObject({ id: id('g1'), title: 'Run 10k', domain: 'running', isDeleted: false })
      expect(row?.unit).toBeUndefined()
    })

    it('updates only the columns in a later upsert and keeps the rest', async () => {
      const { a } = await makePair()
      await a.upsert('goal', { id: id('g1'), title: 'Run 10k', unit: 'km' })
      await a.upsert('goal', { id: id('g1'), title: 'Run 12k' })
      expect(await a.get('goal', id('g1'))).toMatchObject({ title: 'Run 12k', unit: 'km' })
    })

    it('rejects a table or column the schema does not define', async () => {
      const { a } = await makePair()
      await expect(a.upsert('goal', { id: id('g1'), nonsense: 'x' } as never)).rejects.toThrow(/column/i)
      await expect(a.upsert('nope' as never, { id: id('x') })).rejects.toThrow(/table/i)
    })

    it('hides soft-deleted rows from list but can still read them on request', async () => {
      const { a } = await makePair()
      await a.upsert('goal', { id: id('g1'), title: 'x' })
      await a.upsert('goal', { id: id('g2'), title: 'y' })
      await a.softDelete('goal', id('g1'))
      expect((await a.list('goal')).map(r => r.id)).toEqual([id('g2')])
      expect((await a.list('goal', { includeDeleted: true })).map(r => r.id).sort()).toEqual([id('g1'), id('g2')])
      expect(await a.get('goal', id('g1'), { includeDeleted: true })).toMatchObject({ isDeleted: true, title: 'x' })
    })

    it('brings a soft-deleted row back with restore and keeps its columns', async () => {
      const { a } = await makePair()
      await a.upsert('annotation', { id: id('n1'), observationId: 'o', key: 'k', value: '1' })
      await a.softDelete('annotation', id('n1'))
      expect(await a.get('annotation', id('n1'))).toBeUndefined()
      await a.restore('annotation', id('n1'))
      expect(await a.get('annotation', id('n1'))).toMatchObject({ value: '1', isDeleted: false })
    })

    it('lets a restore on one device beat an older delete from another', async () => {
      const { a, b, sync, pause } = await makePair()
      await a.upsert('link', { id: id('l1'), slotId: 's', observationId: 'o' })
      await sync()
      await a.softDelete('link', id('l1'))
      await pause(5)
      await b.restore('link', id('l1'))
      await sync()
      for (const d of [a, b]) expect(await d.get('link', id('l1'))).toMatchObject({ isDeleted: false })
    })

    it('does not let an upsert from a device that never saw the row undo another device’s delete', async () => {
      const { a, b, sync, pause } = await makePair()
      await a.upsert('goal', { id: id('g1'), title: 'x' })
      await a.softDelete('goal', id('g1'))
      await pause(10)
      await b.upsert('goal', { id: id('g1'), title: 'x' })
      await sync()
      expect(await a.get('goal', id('g1'))).toBeUndefined()
      expect(await b.get('goal', id('g1'))).toBeUndefined()
      expect(await a.get('goal', id('g1'), { includeDeleted: true })).toMatchObject({ isDeleted: true, title: 'x' })
    })

    it('round-trips binary data', async () => {
      const { a } = await makePair()
      const bytes = new Uint8Array([0, 1, 2, 250, 255])
      await a.upsert('seriesChunk', { id: id('c1'), observationId: 'o1', seq: 0, bytes })
      expect((await a.get('seriesChunk', id('c1')))?.bytes).toEqual(bytes)
    })

    it('copies rows to the other device on sync', async () => {
      const { a, b, sync } = await makePair()
      await a.upsert('goal', { id: id('g1'), title: 'x' })
      expect(await b.get('goal', id('g1'))).toBeUndefined()
      await sync()
      expect(await b.get('goal', id('g1'))).toMatchObject({ title: 'x' })
    })

    it('merges edits to different columns of one row from two devices', async () => {
      const { a, b, sync } = await makePair()
      await a.upsert('slot', { id: id('s1'), title: 'old', detail: 'old' })
      await sync()
      await a.upsert('slot', { id: id('s1'), title: 'A title' })
      await b.upsert('slot', { id: id('s1'), detail: 'B detail' })
      await sync()
      for (const d of [a, b]) expect(await d.get('slot', id('s1'))).toMatchObject({ title: 'A title', detail: 'B detail' })
    })

    it('keeps both an offline edit and an offline delete of the same row', async () => {
      const { a, b, sync, pause } = await makePair()
      await a.upsert('slot', { id: id('s1'), title: 'old' })
      await sync()
      await a.upsert('slot', { id: id('s1'), title: 'edited on A' })
      await pause(5)
      await b.softDelete('slot', id('s1'))
      await sync()
      for (const d of [a, b]) {
        expect(await d.get('slot', id('s1'), { includeDeleted: true })).toMatchObject({ title: 'edited on A', isDeleted: true })
      }
    })

    it('lets the later write win per column when both devices write the same column', async () => {
      const { a, b, sync, pause } = await makePair()
      await a.upsert('annotation', { id: id('n1'), observationId: 'o', key: 'note', value: 'from A' })
      await pause(5)
      await b.upsert('annotation', { id: id('n1'), observationId: 'o', key: 'note', value: 'from B' })
      await sync()
      for (const d of [a, b]) {
        expect(await d.get('annotation', id('n1'))).toMatchObject({ value: 'from B' })
        expect((await d.list('annotation')).length).toBe(1)
      }
    })

    it('treats a repeated sync as a no-op and converges to identical state', async () => {
      const { a, b, sync } = await makePair()
      await a.upsert('goal', { id: id('g1'), title: 'x' })
      await b.upsert('goal', { id: id('g2'), title: 'y' })
      await sync()
      await sync()
      const dump = async (s: Store) => JSON.stringify((await s.list('goal', { includeDeleted: true })).map(r => [r.id, r.title, r.isDeleted]).sort())
      expect(await dump(a)).toBe(await dump(b))
      expect((await a.list('goal')).length).toBe(2)
    })

    describe('change notifications', () => {
      const waitFor = async (what: string, check: () => boolean, ms = 15_000) => {
        for (let waited = 0; waited <= ms; waited += 50) {
          if (check()) return
          await new Promise<void>(resolve => setTimeout(resolve, 50))
        }
        throw new Error(`Timed out waiting for ${what}`)
      }

      it('tells a subscriber about a write made on the same device', async () => {
        const { a } = await makePair()
        let calls = 0
        const stop = a.subscribe(() => { calls++ })
        await a.upsert('goal', { id: id('n1'), title: 'x' })
        await waitFor('a notification for the local write', () => calls > 0)
        stop()
      })

      it('tells a subscriber about deletes and restores too', async () => {
        const { a } = await makePair()
        await a.upsert('goal', { id: id('n1'), title: 'x' })
        let calls = 0
        const stop = a.subscribe(() => { calls++ })
        await a.softDelete('goal', id('n1'))
        await waitFor('a notification for the delete', () => calls > 0)
        const afterDelete = calls
        await a.restore('goal', id('n1'))
        await waitFor('a notification for the restore', () => calls > afterDelete)
        stop()
      })

      it('batch: returns the work\'s result, and subscribers hear about everything written inside it', async () => {
        const { a } = await makePair()
        let calls = 0
        const stop = a.subscribe(() => { calls++ })
        const result = await a.batch(async () => {
          for (let i = 0; i < 5; i++) await a.upsert('goal', { id: id('b' + i), title: 'g' + i })
          return 'done'
        })
        expect(result).toBe('done')
        await waitFor('a notification after the batch', () => calls > 0)
        expect((await a.list('goal')).length).toBe(5)
        stop()
      })

      it('batch: a subscriber keeps hearing about writes made after the batch has ended', async () => {
        const { a } = await makePair()
        let calls = 0
        const stop = a.subscribe(() => { calls++ })
        await a.batch(async () => { await a.upsert('goal', { id: id('k1'), title: 'in batch' }) })
        await waitFor('the notification for the batch', () => calls > 0)
        await new Promise<void>(resolve => setTimeout(resolve, 500)) // let the re-attached probes settle
        const settled = calls
        await a.upsert('goal', { id: id('k2'), title: 'after batch' })
        await waitFor('a notification for a write after the batch', () => calls > settled)
        stop()
      })

      it('batch: a failing batch passes its error on and still tells subscribers about what it wrote', async () => {
        const { a } = await makePair()
        let calls = 0
        const stop = a.subscribe(() => { calls++ })
        await expect(a.batch(async () => {
          await a.upsert('goal', { id: id('f1'), title: 'kept' })
          throw new Error('boom')
        })).rejects.toThrow('boom')
        await waitFor('a notification after the failed batch', () => calls > 0)
        expect((await a.get('goal', id('f1')))?.title).toBe('kept')
        stop()
      })

      it('batch: batches nest, and a subscriber added mid-batch still hears the end of it', async () => {
        const { a } = await makePair()
        let calls = 0
        let stop = () => {}
        await a.batch(async () => {
          stop = a.subscribe(() => { calls++ })
          await a.batch(async () => { await a.upsert('goal', { id: id('n1'), title: 'inner' }) })
          await a.upsert('goal', { id: id('n2'), title: 'outer' })
        })
        await waitFor('a notification after nested batches', () => calls > 0)
        expect((await a.list('goal')).length).toBe(2)
        stop()
      })

      it('tells a subscriber when the other device\'s change arrives through sync', async () => {
        const { a, b, sync } = await makePair()
        let calls = 0
        const stop = a.subscribe(() => { calls++ })
        await b.upsert('goal', { id: id('n2'), title: 'from b' })
        await sync()
        await waitFor('a notification for the synced change', () => calls > 0)
        expect((await a.get('goal', id('n2')))?.title).toBe('from b')
        stop()
      })

      it('tells a subscriber when a synced change is older than the row\'s newest change but still changes a column', async () => {
        // Two devices edit different columns of one row offline; the later edit is on this device. The other
        // device's earlier edit still wins its own column, so the row's data changes without its newest-change time moving.
        const { a, b, sync, pause } = await makePair()
        await a.upsert('goal', { id: id('n4'), title: 'one', status: 'active' })
        await sync()
        await b.upsert('goal', { id: id('n4'), status: 'done' })
        await pause(20)
        await a.upsert('goal', { id: id('n4'), title: 'two' })
        let calls = 0
        const stop = a.subscribe(() => { calls++ })
        await new Promise<void>(resolve => setTimeout(resolve, 300))
        const before = calls
        await sync()
        await waitFor('a notification for the older edit that still changed a column', () => calls > before)
        expect(await a.get('goal', id('n4'))).toMatchObject({ title: 'two', status: 'done' })
        stop()
      })

      it('stops telling a subscriber once it has unsubscribed', async () => {
        const { a } = await makePair()
        let calls = 0
        const stop = a.subscribe(() => { calls++ })
        await a.upsert('goal', { id: id('n3'), title: 'x' })
        await waitFor('the first notification', () => calls > 0)
        stop()
        const seen = calls
        await a.upsert('goal', { id: id('n3'), title: 'y' })
        await new Promise<void>(resolve => setTimeout(resolve, 1000))
        expect(calls).toBe(seen)
      })

      it('stays quiet when nothing changes', async () => {
        const { a } = await makePair()
        let calls = 0
        const stop = a.subscribe(() => { calls++ })
        await new Promise<void>(resolve => setTimeout(resolve, 1000))
        expect(calls).toBe(0)
        stop()
      })
    })
  })
}
