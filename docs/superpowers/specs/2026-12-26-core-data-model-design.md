# Core data model and storage seam (piece 1)

Status: approved in conversation 2026-12-26; implementation in progress.
Scope: the generic goal/progress model, a storage interface, a reference in-memory store, migrations, and an Evolu adapter. No UI. The running domain pack (importers, zones, drift) is piece 2.

## Decisions and evidence

| Decision | Why | Evidence |
|---|---|---|
| Local-first, single user, multi-device | Phone imports, laptop plans | Product requirement |
| Adopt Evolu for sync, behind a storage interface | Spike verified idempotent IDs, per-column merge after offline divergence, persistence on iOS WebKit, E2EE by default | Spike results, 2026-12-26 (desktop WebKit + iOS 26.4 Simulator) |
| Domain code never imports Evolu | Evolu API churns; swap-out must stay cheap | Evolu 7→8 rename, two construction APIs |
| Keep a plain JSON export | Data is never locked in | Evolu relay free tier "may delete data" |
| Observations are immutable and keyed-hash IDs | Idempotent imports from two devices; IDs do not reveal source keys | Spike: two devices importing one source key gave one row |
| Mutable data merges per column; no JSON blob columns for fields users edit concurrently | Evolu merges per column; a JSON blob would be last-writer-wins as a whole | Spike: edit vs delete of one row both survived |
| Annotations are one row per (observation, key) | Per-field merge of user-entered readings | same |
| Links are separate rows with deterministic IDs | Toggling completion must not drop a link (bug found in the reference app); concurrent links resolve deterministically | Reference app review |
| Slot order is a fractional-index string | One LWW write per move | Figma, Rocicorp prior art |
| Large series are chunked below the row limit | Evolu rejects a row over 640,000 bytes | Spike: 90,000-point series rejected |
| Schema version is stored; old code refuses to run on newer data | Devices update at different times (stale service worker) | Protocol review |

## Entities

All rows also carry Evolu's `createdAt`, `updatedAt`, `isDeleted`. Deletes are soft and never collected.

- **goal**: `id, domain, title, metricKey, direction (increase|decrease|hit), target (number|null), unit, startDay, endDay (null), status (active|done|dropped)`
- **plan**: `id, goalId, title, startDay`
- **slot**: `id, planId, position (fractional index), title, detail, scheduledDay (null), optional (0|1), doneAt (null)`
- **observation**: `id, domain, kind, occurredAt (ISO), day, source, payload (JSON text)`
- **seriesChunk**: `id (hash of observationId + seq), observationId, seq, bytes`, each chunk at most 256 KiB
- **annotation**: `id (hash of observationId + key), observationId, key, value (JSON text)`
- **link**: `id (hash of slotId + observationId), slotId, observationId`
- **meta**: `id (key), value`, holding `schemaVersion` and `minReader`

## Rules

1. `importObservation` is idempotent: same `(domain, sourceKey)` gives the same ID; re-import updates payload columns only and never touches annotations or links.
2. A slot's effective run is the newest non-deleted link by `updatedAt`, ties broken by link ID. Completion (`doneAt`) is independent of links.
3. Deleting and editing the same row concurrently keeps both effects (per-column merge). Reading code treats `isDeleted` as final for display.
4. Progress is derived on read from observations via a metric registry; nothing derived is stored.
5. On open, if stored `schemaVersion` > supported, throw `StoreTooNewError` and write nothing. Otherwise run pending migrations in order; migrations are idempotent and use deterministic IDs so two devices migrating concurrently converge.

## Testing

- Pure logic: Vitest in Node, written test-first.
- `MemoryStore` models Evolu's per-column last-write-wins with an injected logical clock, so convergence rules are tested without a browser.
- One contract suite runs against both `MemoryStore` (Node) and the Evolu adapter (real WebKit via Playwright, two isolated origins as two devices).

## Out of scope for this piece

UI, running importers and metrics, relay hosting, passkey or device-secret auth, Home Screen mode testing on a physical iPhone.

## Verification and known limits (after review)

- One store contract and one domain-after-sync suite run against MemoryStore (Node) and against two real Evolu instances syncing through a local relay inside WebKit (`npm run test:evolu`).
- Writes that mean "this row is live" (annotation set, link, series chunk) always write the deleted flag, so a later write beats an earlier delete from another device. Observation import deliberately does not, so a removed run stays removed.
- A run belongs to its newest link; unlinking the winning link clears the older conflicting links on that slot.
- Series carry a SHA-256 digest next to the chunk count; a read whose chunks do not hash to it throws `SeriesIncompleteError`.
- Schema version and minimum-reader facts are grow-only records (largest wins). `assertReadable` can be called after each sync.
- Timestamps are compared as instants; `observations.import` rejects text that is not a timestamp.
- Not covered: filtering on an explicit null (Evolu never matches, MemoryStore does; the domain does not use it); a mutation in flight when an Evolu instance is disposed never settles; Evolu hides changes from a device whose clock is far ahead; no test on a real iPhone or in a Home Screen app; relay hosting untested.
