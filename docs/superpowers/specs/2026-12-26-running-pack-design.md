# Running pack (piece 2)

Everything running-specific lives in `src/running/` and talks to the core only through the `Domain` facade. Nothing here knows about Evolu, React or IndexedDB.

## What is ported from the reference app, and what changes

| Reference behaviour | Here |
| --- | --- |
| Workout = one object with arrays inside | Observation (`running`/`run`) with a small JSON payload; the heart-rate and recovery traces are one chunked series (binary) |
| Overlay (mph, incline, steady window, lift, notes) | One annotation per key, so two devices editing different keys merge |
| Progress map `{done, workoutId}` | Slot `doneAt` plus a link row; completing never touches the link |
| Hidden list for deleted imports | Observation soft delete; a re-import keeps it hidden |
| `steadyMetrics` returns `undefined` for many reasons | Returns `{state:'unavailable', reason}` so the UI can say why |
| Recovery kept to 120 s in parsers, validator rejects more | One constant, 300 s, used by both parsers |
| HAE cadence estimated only when HR is in minute buckets | Estimated from step buckets alone when they cover 80% of the run |
| Apple avg/max HR only from `WorkoutStatistics` | Derived from the trace (time-weighted mean, max) when the statistic is absent |
| Zone bounds snapshot per run | Snapshot annotation `bounds`, written once, never overwritten by a re-import |
| Fixed 8-week plan in code | `PlanTemplate` data, applied with deterministic ids so two devices applying it converge |

## Data layout

- Run observation: `domain=running`, `kind=run`, `sourceKey = apple:<start>:<end>:<source>` or `hae:<id>`, `occurredAt` = start (ISO), `day` = local start day, payload `{origin, seconds, elapsed?, miles?, energy?, avg?, max?, cadence?, indoor?, minuteBuckets?, drop1?, drop2?, recordedZones?, title?}`.
- Trace series: header (`hrCount`, `recoveryCount`, uint32 LE) then Float32 LE `(t, bpm)` pairs, hr first.
- Resting heart rate: observation `kind=resting-hr`, `sourceKey = rhr:<day>`; the reading with the latest timestamp wins.
- Settings (`maxHr`, `restingHr`, `planStart`, manual zone bounds): one meta row each, so settings merge per key.

## Importers

`parseHae(json)` and `parseApple(blob)` return a `RunBatch` (`runs`, `restingDays`, `ignored`). `importBatch(domain, batch)` writes it and reports added / updated / hidden. Importing the same file twice, or the same run from two devices, produces one observation. A re-import never replaces a longer or finer trace with a shorter one.

## Verified format facts and how the parsers treat them

Sources: the Health Auto Export help centre (workouts and metrics pages), its server model, user issue reports, and Apple's developer documentation. Apple publishes no schema for `export.xml`; its structure below is from third-party documentation and is medium confidence. **No real export was available, so every parser test uses a synthetic file built from these facts.** Run one real file of each kind through the importer before relying on it.

- HAE dates are `yyyy-MM-dd HH:mm:ss Z`; the day of a run is the date as written (where the user was), never the UTC day.
- HAE heart-rate data is per clock minute or per second depending on the user's export setting. A minute bucket can start up to a minute before the run, so the first bucket is kept (`t = -60`) and so is a step bucket that starts early.
- HAE activity names include `Outdoor_Run` (underscore) and, on iOS 26, localised names. Localised names are not guessed: they are reported in `skippedTypes` so the user sees what was passed over.
- HAE `duration` is treated as active time (probably true, unverified); wall-clock time comes from start and end, and a difference of more than 3 s marks the run as paused for the steady-window metrics.
- HAE workout ids are assumed stable across exports (not documented). If they are not, re-exports would create duplicates; `findDuplicateRuns` reports runs that cover the same time.
- Apple heart-rate readings are top-level `Record` elements. They are matched to a run by time, preferring the run's own source and falling back to the source with the most readings (third-party apps record under their own source).
- Apple `duration` is active time; without it, active time is wall-clock time minus the pause/resume events. Cadence comes from the `StepCount` workout statistic over active time.
- The export file can exceed 1 GiB; the limit is 3 GiB (zip32). A 540 MB synthetic export parses in about 6 s with about 150 MB of memory in Node.
- Apple `WorkoutActivity` children (iOS 16+ multi-activity workouts) are not read; workout-level statistics are.

## Resolved from review

Importing the same run twice or from two devices converges; a partially synced series is never overwritten by a coarser one; average and maximum heart rate always describe the trace that is kept; resting readings are one row per reading and the newest of each day is read; an interrupted manual-log merge can be retried; a series whose chunks no longer match its digest is rewritten by the next import; Apple recovery stops at the next run's start; overlapping manual and automatic pauses are counted once; applying a template on a second device no longer resets completion.

## Open items

- Unverified against a real file: whether Apple writes timestamps in the device's zone at export time rather than the workout's zone (a run near midnight after travel could land on the wrong day; `HKTimeZone` metadata could fix it), and whether iOS 16+ nests `WorkoutStatistics` inside `WorkoutActivity` (this parser reads only workout-level statistics).

- A run imported once from Apple and once from HAE is two observations; `findDuplicateRuns` reports them and the UI decides.
- Apple `StepCount` records outside workouts are not summed (phone and watch overlap; double counting).
- Applying a template on two devices that have never synced can reset a title, detail or position edited meanwhile on the other device. The UI should offer it from one device.
- `deleteDatabase`, export/backup of the Evolu data and relay hosting belong to piece 3.
