import { AppName, RelayUrlFromString, type AppOwner, type OwnerSecret } from '@evolu/common'

export interface TrackerOptions {
  /** The owner secret: new (`newOwnerSecret()`) on the first device, or restored from the recovery phrase. */
  secret: OwnerSecret
  /** Relay to sync through, e.g. `wss://tracker.example.com`. Without one the data stays on this device. */
  relayUrl?: string
  appName?: string
  /** Test instances keep their database in memory and share nothing except through the relay. */
  memoryOnly?: boolean
  /** Called after this device's data is deleted. Without it Evolu reloads the page, which is what the app wants. */
  onDatabaseDeleted?: () => void
}

/** What the tracker hands to Evolu. Kept apart so the privacy-relevant choices can be tested without a browser. */
export function evoluConfig(options: TrackerOptions, owner: AppOwner) {
  return {
    appName: AppName.orThrow(options.appName ?? 'GoalTracker'),
    appOwner: owner,
    // Must stay empty: left out, Evolu syncs with its public testing relay (free.evoluhq.com). Sync is switched
    // on explicitly by the tracker's connect(), only to the relay the user configured.
    transports: [] as never[],
    memoryOnly: options.memoryOnly ?? false,
    ...(options.onDatabaseDeleted ? { onDatabaseDeleted: options.onDatabaseDeleted } : {}),
  }
}

/** Normalises what a person typed (case, missing trailing slash) and says what is wrong in plain words. */
export function normalizeRelayUrl(text: string) {
  const parsed = RelayUrlFromString.fromUnknown(text.trim())
  if (!parsed.ok) throw new Error('That relay address is not usable. It should look like wss://relay.example.com (ws:// only for a relay on this computer).')
  // Plain ws:// sends everything unencrypted over the network and an https page may not use it anyway; it is for a relay on this computer.
  const { protocol, hostname } = new URL(parsed.value)
  if (protocol === 'ws:' && !['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
    throw new Error('Use a wss:// relay address. Plain ws:// is only for a relay on this computer (localhost).')
  }
  return parsed.value
}
