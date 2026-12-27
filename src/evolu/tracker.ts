import {
  createAppOwner, createOwnerWebSocketTransport, createRun, 
} from '@evolu/common'
import { createEvolu } from '@evolu/common/local-first'
import { createEvoluDeps } from '@evolu/web'
import { createDomain } from '../domain.ts'
import { createIdFactory } from '../ids.ts'
import { exportSnapshot, serializeSnapshot } from '../backup/snapshot.ts'
import { evoluConfig, normalizeRelayUrl, type TrackerOptions } from './config.ts'
import { evoluSchema } from './schema.ts'
import { idSecretFrom, mnemonicOf } from './secret.ts'
import { createEvoluStore } from './store.ts'

export type Tracker = Awaited<ReturnType<typeof openTracker>>

/**
 * One device's tracker: the database, the domain API on top of it, and sync with the relay. Every device
 * opened with the same secret ends up with the same data and the same row ids.
 */
export async function openTracker(options: TrackerOptions) {
  // Checked first: a bad address must not leave an opened database behind.
  let relayUrl: ReturnType<typeof normalizeRelayUrl> | undefined
  if (options.relayUrl !== undefined) relayUrl = normalizeRelayUrl(options.relayUrl)
  const owner = createAppOwner(options.secret)
  const run = createRun(createEvoluDeps() as never) as any
  const evolu = (await run.ok(createEvolu(evoluSchema as never, evoluConfig(options, owner)))) as any
  const store = createEvoluStore(evolu, evoluSchema)
  const domain = createDomain({ store, ids: createIdFactory(idSecretFrom(options.secret)) })

  const transport = relayUrl ? createOwnerWebSocketTransport({ url: relayUrl, ownerId: owner.id }) : undefined
  let unuse: (() => void) | undefined
  const connect = () => {
    if (!transport) throw new Error('No relay is configured, so there is nothing to sync with.')
    unuse ??= evolu.useOwner(owner, { transports: [transport] }) as () => void
  }
  const disconnect = () => { unuse?.(); unuse = undefined }
  if (transport) connect()

  return {
    ownerId: owner.id as string,
    store,
    domain,
    /** The 24 words that restore this data on another device. Show them to the user only. */
    recoveryPhrase: () => mnemonicOf(options.secret),
    connect,
    disconnect,
    /** A backup that does not depend on any server: every row, as text the user can keep. */
    async backup(now: () => Date = () => new Date()) {
      return serializeSnapshot(await exportSnapshot(store, { now, ownerId: owner.id as string }))
    },
    /**
     * Removes this device's copy. The relay keeps its encrypted copy and other devices keep theirs. Changes
     * that have not reached the relay or another device yet are lost, so offer `backup()` first.
     */
    async deleteLocalData() {
      disconnect()
      const result = await evolu.deleteDatabase()
      if (!result.ok) throw new Error(`Could not delete the data on this device: ${JSON.stringify(result.error)}`)
    },
    async close() {
      disconnect()
      await evolu[Symbol.asyncDispose]()
    },
  }
}
