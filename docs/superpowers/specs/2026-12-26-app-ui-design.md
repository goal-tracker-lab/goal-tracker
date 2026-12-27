# Piece 4: the app (UI)

Goal: a phone-first PWA, installed from GitHub Pages to the iPhone Home Screen, that works fully offline and
syncs through the user's own relay when one is configured. Generic shell, running as the first domain.

## Decisions (and why)

- **Preact 11** with TSX, bundled by Vite (already in the repo). Chosen over React for size (the page already
  carries SQLite WASM), over a no-framework page for testability of stateful screens. No router library: four tabs
  and sheets are state, so the URL needs no server support (Pages has no rewrites).
- **Static hosting under a sub-path.** `base: './'` so the same build works at `/goal-tracker/` and anywhere
  else. Verified earlier with a plain static server: persistence, sub-path, no cross-origin isolation needed.
- **Device settings in `localStorage`** (owner secret as hex, relay address). The data itself is in OPFS through
  Evolu. The recovery phrase is shown on demand and once at creation with a confirm step; losing both the device
  and the phrase loses the data, and the UI says so plainly.
- **Data hook**: screens read through `useData(load)`, which runs `load(domain)` and again whenever
  `Store.subscribe` fires (coalesced to one run per animation frame) so a sync or another tab updates the screen.
- **Service worker**: a small hand-written one (no build plugin): the app shell is cached on install from a
  build-generated file list, assets are cache-first (hashed names), the page is network-first with cache fallback.
  A new version takes over on the next launch, never mid-use (iOS reloads unpredictably otherwise).
- **No version numbers in the UI.**

## Screens

1. **Welcome** (no secret on this device): *Start new* (generates the secret, shows the 24-word phrase, asks to
   confirm by retyping three requested words) or *Add this device* (type the phrase; clear errors from
   `parseMnemonic`).
2. **Today**: this week's plan sessions, latest run, goals closest to done.
3. **Goals**: progress for each goal (derived on read), add/edit/finish a goal, detail with a chart.
4. **Runs**: list, detail with heart-rate chart and the overlay (lift day, notes), import files (Health Auto
   Export JSON, Apple Health zip/xml), manual log, duplicate notice, remove.
5. **Plan**: apply the 8-week template from a start day, tick sessions, attach a run to a session.
6. **Settings**: sync (relay address, status, owner id to copy), recovery phrase, running settings (max HR, resting
   HR), backup (download / restore a snapshot file), delete this device's data.

## Build order

- **4a** shell: device settings module, data hook, Welcome, Settings (sync, phrase, backup, delete), PWA
  (manifest, icons, service worker, offline), end-to-end tests in WebKit including two devices pairing through a
  relay.
- **4b** goals and running screens, then plan and Today.
- Each part ends with an independent review.

## Testing

- Pure logic (`device.ts`, data hook scheduling, formatters, snapshot file naming) in Node.
- End-to-end in WebKit against the built app served from a sub-path: onboarding, add-device pairing across two
  browser contexts through a real relay, offline reload via the service worker, backup and restore round trip.
- A screenshot pass per screen at iPhone size to look at the layout (a human-visible check, not an assertion).

## Outcomes and behaviour worth knowing

- **Store.batch.** Evolu re-runs every loaded query after every write, so a live change probe per table made a
  1500-run import cost about twice as much (96 s against 45 s in WebKit). `Store.batch(work)` detaches the probes
  while a bulk operation runs (import, backup restore, starting the plan), attaches them again at the end of the
  outermost batch, and tells every subscriber once. Batches nest. The importer reports progress ("Saving… 300 of
  1500 runs"). Still slow-ish: about 30 ms per run, spent in the importer's own reads and writes.
- **Service worker.** Install caches every built file (requested with `cache: 'reload'`, so an HTTP cache cannot
  serve a stale copy into the new version). Pages are network first but only a good answer within three seconds
  counts: an error page, a captive portal or a hung connection falls back to the cached copy. A new version takes
  over on the next launch, never under a running app. The cache name is a hash of every file's name and contents.
- **Which data is this?** The device remembers the public owner id of the stored data (`gt.owner`). A recovery phrase
  that opens different data, or a backup file made from different data, asks for confirmation before it is used.
  Backups carry the owner id outside the checksum (advisory only).
- **iPhone/iPad.** Safari and the Home Screen app keep separate storage. The welcome screen says so when it is
  opened in the browser on those devices. After setup the app asks the browser for persistent storage.
- **Subscribe limits.** The change probe covers every small column but not binary columns or an observation's payload
  (those arrive with the next refresh). A write to a large table with a screen open costs a few milliseconds more.

## Known limits (not done)

- Nothing has been run on a real iPhone or from the Home Screen; WebKit under Playwright is the stand-in.
- No real Health Auto Export or Apple Health file has been tried; the parsers are tested on constructed files and
  the reference app's fixtures.
- Hosting is prepared but not done: the app builds as plain static files for any sub-path, and the relay has a
  Dockerfile and a `render.yaml` that have not been built or run.

## Review round 2 (whole UI): what changed and what stays open

Fixed: a double tap on Create goal / Save run saved twice (`useAction` locks a screen action while it runs, and a hand-logged
run keeps one key per form); failures in goal status, delete goal, remove run and plan ticks are shown instead of
vanishing (a failed tick puts the checkbox back); a tab that was asleep while the user started over can no longer wipe
the new secret (`forgetIfStill`); focus styles for select and summary; a larger Unlink tap target. Tests added for
batch re-attachment (a write after a batch still notifies) and for dispose during a load.

Open, on purpose:
- Row ids come from the owner secret, so restoring another owner's backup and later importing the same health file
  creates a second copy of each run. The confirmation says so.
- Two deployments of this app on one GitHub Pages origin (for example a fork under the same user) share the
  `goal-tracker-*` caches, the `gt.*` settings and the database name. Use one deployment per origin.
- If Evolu never answers while a batch re-attaches (a refused database), "Saving…" can stay on screen.
- Focus does not move when a list switches to a detail view.

## Review round 3: security, property tests, real iOS Safari

Checks added: a seeded property/fuzz suite (`tests/fuzz`, 300 seeds each; convergence of 2-3 devices with interrupted
syncs, snapshot round trips and tampering, importer on several devices, parser mutation) and `scripts/run-ios-sim.mjs`
(real iOS Safari in the Xcode Simulator: opens the database, imports, logs, plans, pairs with a desktop device through a
relay, reopens with the server unreachable, survives a force-quit; iPhone and iPad layouts audited for tap targets and
overflow).

Found and fixed: a half-arrived row (a sync that delivered a later write of a row before its creating write) crashed
the run and goal lists (readers now treat such a row as not there yet); average heart rate used the new file's
bucket rule on a kept finer trace, and a replaced trace left a stale average; non-finite numbers from extreme file
values; a non-finite goal target made an unrestorable backup; a backup whose observation payload was not JSON was
accepted; the iPhone date field stuck out of its card; tap targets under 44 px; `ws://` to a remote host was accepted;
workout types named like object properties were miscounted; unbounded JSON size; pages workflow gave the build step
deploy rights; and the relay had no per-owner cap on Render. A content security policy is now in the built page
(checked in WebKit and on iOS; style attributes are allowed because they cannot run code).

Reading every run was one store question per row (5.4 s to open Today with 1,500 runs); screens now read through a
read-only copy of the needed tables (0.4 s). The bulk import itself is still about 45 s for 1,500 runs.

Known and accepted: restoring a backup counts as an edit made now (documented on the screen); Safari does not promise
persistence to a page that is only a browser tab (use the Home Screen app and keep backups); same-origin sharing on
GitHub Pages (give the app its own account/organization or domain, see DEPLOY.md); no real Health Auto Export or Apple
Health file has been tried; `npm audit` could not be run here (the machine's npm points at an internal registry).
