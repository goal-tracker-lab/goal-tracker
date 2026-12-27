import { runDomainSyncSuite } from '../contract/domain-sync-suite.ts'
import { runImportersSuite } from '../contract/importers-suite.ts'
import { zipInBrowser } from './zip-in-browser.ts'
import { runRunningSyncSuite } from '../contract/running-sync-suite.ts'
import { runSnapshotSuite } from '../contract/snapshot-suite.ts'
import { runStoreContract } from '../contract/store-contract.ts'
import { createEvoluPair } from './evolu-pair.ts'
import { runPairingSuite } from './pairing.ts'
import { runGuestListSuite } from './guest-list.ts'
import { runLostRelaySuite } from './lost-relay.ts'
import type { Tracker } from '../../src/evolu/tracker.ts'
import { runAll, type Result } from './shim.ts'

const relay = new URLSearchParams(location.search).get('relay') ?? 'ws://127.0.0.1:4010/'
const pairs: { dispose(): Promise<void> }[] = []

runStoreContract('EvoluStore (WebKit, memory-only instances)', async () => {
  const pair = await createEvoluPair(relay)
  pairs.push(pair)
  return pair
})

runDomainSyncSuite('EvoluStore (WebKit, memory-only instances)', async () => {
  const pair = await createEvoluPair(relay)
  pairs.push(pair)
  return pair
})

runRunningSyncSuite('EvoluStore (WebKit, memory-only instances)', async () => {
  const pair = await createEvoluPair(relay)
  pairs.push(pair)
  return pair
})

runImportersSuite('EvoluStore (WebKit)', async () => {
  const pair = await createEvoluPair(relay)
  pairs.push(pair)
  return pair.a
}, zipInBrowser)

runSnapshotSuite('Evolu to Evolu (WebKit)', async () => {
  const pair = await createEvoluPair(relay)
  pairs.push(pair)
  return { from: pair.a, to: pair.b }
})

const trackers: Tracker[] = []
runPairingSuite('Evolu through a relay (WebKit)', relay, tracker => { trackers.push(tracker); return tracker })

const query = new URLSearchParams(location.search)
const guestRelay = query.get('guestRelay')
const guestSecret = query.get('guestSecret')
if (guestRelay && guestSecret) {
  const bytes = Uint8Array.from(guestSecret.match(/../g)!.map(h => parseInt(h, 16)))
  runGuestListSuite(guestRelay, bytes as never, tracker => { trackers.push(tracker); return tracker })
}

const lossyRelay = query.get('lossyRelay')
const lossySecret = query.get('lossySecret')
if (lossyRelay && lossySecret) {
  const bytes = Uint8Array.from(lossySecret.match(/../g)!.map(h => parseInt(h, 16)))
  runLostRelaySuite(lossyRelay, bytes as never, tracker => { trackers.push(tracker); return tracker }, () => (window as any).wipeLossyRelay())
}

const results: Result[] = []
;(window as any).contractResults = results
runAll(r => {
  results.push(r)
  document.body.append(Object.assign(document.createElement('div'), { textContent: `${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.error ? ' :: ' + r.error : ''}` }))
}).then(async () => {
  for (const pair of pairs) await pair.dispose().catch(() => {})
  for (const tracker of trackers) await tracker.close().catch(() => {})
  ;(window as any).contractDone = true
})
