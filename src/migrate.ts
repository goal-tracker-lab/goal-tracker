import type { IdFactory } from './ids.ts'
import type { Store } from './store.ts'

export interface Migration {
  version: number
  name: string
  /** True when apps older than this version must not read or write the data any more. */
  breaking?: boolean
  /** Must be idempotent and use deterministic ids, so a retry or a second device converges. */
  up(context: { store: Store; ids: IdFactory }): Promise<void>
}

export class StoreTooNewError extends Error {
  readonly stored: number
  readonly minReader: number
  readonly supported: number
  constructor(stored: number, minReader: number, supported: number) {
    super(`Stored data is at version ${stored} and needs an app that supports version ${minReader} or newer; this app supports version ${supported}. Update the app.`)
    this.stored = stored
    this.minReader = minReader
    this.supported = supported
    this.name = 'StoreTooNewError'
  }
}

/**
 * Version facts are kept as one row each ("schemaVersion:3", "minReader:3") and the effective value is the
 * largest one. A last-write-wins single value could be pushed backwards by an older app that syncs later;
 * a set that only grows cannot.
 */
const record = (kind: 'schemaVersion' | 'minReader', version: number) => `${kind}:${version}`

async function readVersions(store: Store) {
  const found = { schemaVersion: 0, minReader: 0 }
  for (const row of await store.list('meta')) {
    const match = /^(schemaVersion|minReader):(.*)$/.exec(String(row.value ?? ''))
    if (!match) continue
    const version = Number(match[2])
    if (!Number.isInteger(version) || version < 0) throw new Error(`Version record "${String(row.value)}" has a value that is not a version number.`)
    const kind = match[1] as keyof typeof found
    found[kind] = Math.max(found[kind], version)
  }
  return found
}
const writeRecord = (store: Store, ids: IdFactory, kind: 'schemaVersion' | 'minReader', version: number) =>
  store.upsert('meta', { id: ids.meta(record(kind, version)), value: record(kind, version) })

/** Throws StoreTooNewError when the stored data needs a newer app. Call again after each sync, not only at startup. */
export async function assertReadable(store: Store, _ids: IdFactory, supported: number) {
  const { schemaVersion, minReader } = await readVersions(store)
  if (minReader > supported) throw new StoreTooNewError(schemaVersion, minReader, supported)
}

/**
 * Brings a store up to the newest known version. Data written by a newer app is left alone unless
 * that app marked its change as breaking, in which case this app refuses to touch it.
 */
export async function migrateStore(store: Store, ids: IdFactory, migrations: readonly Migration[]) {
  migrations.forEach((m, i) => {
    if (i > 0 && m.version <= migrations[i - 1]!.version) throw new Error('Migration versions must be strictly ascending.')
  })
  const supported = migrations.at(-1)?.version ?? 0
  await assertReadable(store, ids, supported)
  const { schemaVersion: stored } = await readVersions(store)

  const applied: number[] = []
  let version = stored
  for (const migration of migrations.filter(m => m.version > stored)) {
    await migration.up({ store, ids })
    version = migration.version
    if (migration.breaking) await writeRecord(store, ids, 'minReader', migration.version)
    await writeRecord(store, ids, 'schemaVersion', version)
    applied.push(version)
  }
  return { version, applied }
}
