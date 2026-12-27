# Piece 3: sync, pairing, relay, backup

Status: built, tested and independently reviewed; the review's findings are fixed except where listed below.

## Identity and pairing

- One **owner secret** identifies and encrypts a user's data. Its 24-word recovery phrase is the only thing a
  second device needs (`src/evolu/secret.ts`: `newOwnerSecret`, `mnemonicOf`, `parseMnemonic`).
- `parseMnemonic` accepts any case, spacing and line breaks (Evolu's `MnemonicFromString`), accepts only 24 words (a valid 12-word phrase would parse to a different, 16-byte
  owner) and says what is wrong (empty / wrong word count / not valid) without echoing the phrase.
- The secret behind deterministic row ids is **derived** from the owner secret
  (`HMAC-SHA256(ownerSecret, "goal-tracker/id-secret/v1")`), so a device restored from the phrase computes the same
  ids and importing the same file on two devices yields one run. Verified in WebKit: with a random id secret per
  device the "same ids" test fails.
- `openTracker({secret, relayUrl?, memoryOnly?, onDatabaseDeleted?})` (`src/evolu/tracker.ts`) opens the Evolu
  database for that owner, builds the Store and Domain on it, and syncs through one relay transport.
  `connect()` / `disconnect()` toggle sync; `backup()` returns a snapshot text; `deleteLocalData()` removes this
  device's copy only (the relay and other devices keep theirs); `recoveryPhrase()` is for the recovery screen only.
- Not decided by this piece: where the app keeps the secret on a device (UI piece). iOS can evict site storage, so
  the recovery phrase must be shown and confirmed once data exists.

## Relay

- `relay/server.ts` wraps `createRelay` (`@evolu/nodejs` 4.6.1) with `relay/policy.ts`: a guest list from
  `ALLOWED_OWNER_IDS`, required (empty or missing refuses to start).
- `isOwnerAllowed` runs at the WebSocket upgrade (400 no/invalid owner id, 401 not listed). Because an admitted
  connection can name other owners, `isOwnerWithinQuota` also refuses writes for unlisted owners, which stops
  write-key squatting. Optional per-owner byte cap through `EVOLU_RELAY_MAX_OWNER_BYTES`.
- Owner ids are not secrets, so the list is a guest list, not authentication. Ciphertext only is exposed to
  anyone who learns an id. Documented in `relay/DEPLOY.md`.
- Hosting research (2026-12-26): Fly.io about $2.5-3 / month recommended, a $4-6 VPS with Caddy as the fallback;
  Cloudflare Containers (ephemeral disk) and Cloud Run (no persistent disk) rejected. One machine, one volume.
- Not done: nothing is deployed. Deploying needs the user's hosting account and consent.
- The Dockerfile has not been built (no Docker on the dev machine); the same install-and-start sequence was run
  in a clean directory without Docker.

## Backup, export and deletion

- Domain-level snapshot (`src/backup/snapshot.ts`): every row of every table as JSON text with a SHA-256
  checksum; import validates before writing and has `missing` (default) and `overwrite` modes. This is the
  server-independent backup, restorable into any Store.
- Evolu `exportDatabase()` exists but is a raw SQLite file tied to Evolu's schema; not used.
- Deleting data on a device: `deleteLocalData()`. Deleting the relay's copy is an operator action (delete the
  volume) and needs the owner removed from the guest list first or devices upload again.

## Tests

- Node: policy, secret, snapshot, plus all earlier suites.
- WebKit against real Evolu and relays (`npm run test:evolu`): restored device receives data, same ids, changes
  flow back, wrong phrase sees nothing, offline then catch-up, backup into a relay-less device, local deletion,
  guest-list relay admits the listed owner and turns a stranger away. Mutation-checked: random id secret and
  open policy are both caught.

## Open items

- Real iPhone / Home Screen test (background suspension of the WebSocket is documented behaviour, not verified).
- Hosted relay test after deployment; proxy idle timeout above 30 s.
- Write keys cannot be rotated in Evolu yet.

## Review outcome (independent code review, 2026-12-26)

Fixed, each with a test that fails without the fix:
- Recovery phrase is 24 words, not 12; 12-word phrases are refused instead of opening another owner.
- Snapshot validation really runs before any write (inherited-property column names, non-base64 bytes, bad ids,
  non-boolean deleted flag, malformed rows); overwrite mode now clears columns the snapshot leaves empty.
- Relay address typed loosely is normalised; an unusable one is explained before any database opens.
- The id-secret derivation is pinned by a golden vector.
- The "writes for unlisted owners are refused" path now has a WebKit test that reaches it (the old test was
  stopped earlier, at the connection check).
- The no-default-relay setting is tested (it decides whether data goes to Evolu's public relay).

Not fixable here, documented instead (`relay/DEPLOY.md`): a listed owner id can be read, and its write key
claimed first, by anyone who knows the id. Closing it needs a custom storage layer that knows each owner's write
key. Also: `deleteLocalData` loses changes that never synced (offer a backup first); deleting a persistent
(OPFS) database is not tested, only memory databases.

## A relay that loses its data

Tested in WebKit: after the relay's database is wiped and the relay restarted, connected devices refill it, a
device that joins afterwards receives everything, and a device that was offline during the wipe refills it when
it reconnects. So the relay is replaceable and its disk is not the only copy; this is what makes a free host
without a persistent disk workable. The squatting window above reopens after each wipe.
