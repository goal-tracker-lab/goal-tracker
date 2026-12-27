import { OwnerId } from '@evolu/common'

/**
 * Reads ALLOWED_OWNER_IDS. An empty or missing list is an error, never "allow everyone": a relay that
 * forgot its setting would otherwise store data for strangers.
 */
export function parseAllowedOwners(value: string | undefined): string[] {
  const entries = (value ?? '').split(/[\s,]+/).filter(Boolean)
  if (entries.length === 0) {
    throw new Error('ALLOWED_OWNER_IDS is empty. List the owner id of each device group this relay serves, separated by commas.')
  }
  for (const entry of entries) {
    if (!OwnerId.fromUnknown(entry).ok) throw new Error(`ALLOWED_OWNER_IDS has an entry that is not an owner id: ${entry}`)
  }
  return entries
}

/**
 * The relay's access rules. Owner ids are not secret, so this is a guest list, not authentication: it
 * keeps unlisted owners from storing data here. It does NOT protect a listed owner: anyone who knows that id
 * can read its encrypted changes, and can claim its write key by writing first (before the owner's first
 * sync, or after the relay's database was replaced). What the relay stores is encrypted either way.
 */
export function createPolicy(options: { allowed: readonly string[]; maxOwnerBytes?: number }) {
  const allowed = new Set(options.allowed)
  return {
    // Checked when a connection opens, using the owner id named in the URL.
    isOwnerAllowed: (ownerId: OwnerId, { signal }: { signal: AbortSignal }) => !signal.aborted && allowed.has(ownerId),
    // Checked before every write, for whichever owner the write belongs to: an admitted connection can name others.
    isOwnerWithinQuota: (ownerId: OwnerId, requiredBytes: number) =>
      allowed.has(ownerId) && (options.maxOwnerBytes === undefined || requiredBytes <= options.maxOwnerBytes),
  }
}
