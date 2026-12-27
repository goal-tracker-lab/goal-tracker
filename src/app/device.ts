import type { OwnerSecret } from '@evolu/common'
import { normalizeRelayUrl } from '../evolu/config.ts'

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>

export type Identity =
  | { state: 'none' }
  | { state: 'ready'; secret: OwnerSecret }
  /** Something is stored but is not a usable secret. Never treated as a new device: that would orphan the data. */
  | { state: 'damaged' }

const secretKey = 'gt.secret'
const relayKey = 'gt.relay'
const ownerKey = 'gt.owner'

const toHex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')

/** What this device remembers between launches: who the owner is and which relay to sync with. */
export function createDeviceSettings(storage: Storage) {
  return {
    identity(): Identity {
      const stored = storage.getItem(secretKey)
      if (stored === null || stored === '') return { state: 'none' }
      if (!/^[0-9a-f]{64}$/.test(stored)) return { state: 'damaged' }
      return { state: 'ready', secret: Uint8Array.from(stored.match(/../g)!, h => parseInt(h, 16)) as OwnerSecret }
    },
    saveSecret(secret: OwnerSecret, options: { replace?: boolean } = {}) {
      const existing = storage.getItem(secretKey)
      if (existing !== null && existing !== '' && !options.replace) throw new Error('This device already has an owner secret.')
      storage.setItem(secretKey, toHex(secret))
    },
    /** The public id of the owner whose data is stored here; lets a different phrase or backup be noticed. */
    ownerId(): string | undefined {
      return storage.getItem(ownerKey) ?? undefined
    },
    saveOwnerId(id: string) {
      storage.setItem(ownerKey, id)
    },
    relayUrl(): string | undefined {
      return storage.getItem(relayKey) ?? undefined
    },
    /** An empty address switches syncing off. */
    saveRelayUrl(text: string) {
      if (text.trim() === '') { storage.removeItem(relayKey); return }
      storage.setItem(relayKey, normalizeRelayUrl(text))
    },
    /** Forgets everything, but only if the stored secret is still `secret`: a tab that was asleep while the user started over must not undo it. */
    forgetIfStill(secret: Uint8Array) {
      const stored = storage.getItem(secretKey)
      if (stored === toHex(secret)) this.forget()
    },
    forget() {
      storage.removeItem(secretKey)
      storage.removeItem(relayKey)
      storage.removeItem(ownerKey)
    },
  }
}
