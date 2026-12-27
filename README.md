# Goal Tracker

A private goal and training tracker that works offline on your phone and laptop. Running comes first (import Health
Auto Export or Apple Health files, a heart-rate zone view, an eight-week treadmill plan); goals are generic, so other
kinds of training can follow. There is no account and no server that can read your data.

- **Local first.** Everything lives in the browser (SQLite in the origin's private storage). The app works fully offline.
- **Several devices.** An optional relay you run keeps devices in step. It only ever sees encrypted data. Your 24-word
  recovery phrase is the key: write it down, it cannot be reset.
- **Backups.** Settings > Backup writes a plain file that does not depend on any server.

## Put it online

See [DEPLOY.md](DEPLOY.md) (GitHub Pages for the app, a free host for the optional relay) and [relay/DEPLOY.md](relay/DEPLOY.md).

## Develop

```
npm ci --legacy-peer-deps      # then: scripts/lock-public.sh if you ever run npm install
npm run dev                    # local dev server
npm test                       # unit, property and fuzz tests in Node
npm run typecheck
npm run build                  # static files in dist/ (any sub-path works)
```

Browser-level checks (WebKit through Playwright; each starts its own relay and servers, run one at a time):

```
node scripts/run-evolu-contract.mjs     # the storage contract against real Evolu, two devices and a relay
node scripts/run-app-e2e.mjs            # the built app end to end, two devices, offline, content security policy
npm run check:static                    # works as plain static files under a sub-path, no special headers
node scripts/run-ios-sim.mjs <folder>   # real iOS Safari in the Xcode Simulator, paired with a desktop device
node scripts/screenshots.mjs <folder>   # screenshots of every screen (DARK=1 for dark mode)
```

Design notes and decisions are in `docs/superpowers/specs/`.
