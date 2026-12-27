import { useEffect, useMemo, useState } from 'preact/hooks'
import { openTracker } from '../evolu/tracker.ts'
import { createDeviceSettings } from './device.ts'
import { Atmosphere } from './atmosphere.tsx'
import { App, type AppContext } from './context.ts'
import { describeError } from './format.ts'
import { Shell } from './screens/shell.tsx'
import { Welcome } from './screens/welcome.tsx'
import { Damaged } from './screens/damaged.tsx'
import { AppUpdate } from './update.tsx'

type Boot =
  | { state: 'welcome' }
  | { state: 'damaged' }
  | { state: 'opening' }
  | { state: 'failed'; message: string }
  | { state: 'ready'; context: AppContext }

export function Root() {
  return <><Atmosphere /><Screens /><AppUpdate /></>
}

function Screens() {
  const device = useMemo(() => createDeviceSettings(localStorage), [])
  const [boot, setBoot] = useState<Boot>(() => {
    const identity = device.identity()
    return identity.state === 'none' ? { state: 'welcome' } : identity.state === 'damaged' ? { state: 'damaged' } : { state: 'opening' }
  })
  // Called by the welcome screens once they have saved a secret on this device.
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const identity = device.identity()
    if (identity.state !== 'ready') return
    let cancelled = false
    const relayUrl = device.relayUrl()
    openTracker({
      secret: identity.secret,
      ...(relayUrl ? { relayUrl } : {}),
      // Runs when this device's data is deleted from any tab: forget who we are, then start over.
      onDatabaseDeleted: () => { device.forgetIfStill(identity.secret); location.reload() },
    }).then(
      tracker => {
        if (cancelled) { void tracker.close(); return }
        // Remember whose data this is (older installs learn it here), and ask the browser not to evict it.
        device.saveOwnerId(tracker.ownerId)
        void navigator.storage?.persist?.().catch(() => {})
        setBoot({ state: 'ready', context: { tracker, device, relayUrl } })
      },
      error => { if (!cancelled) setBoot({ state: 'failed', message: describeError(error) }) },
    )
    return () => { cancelled = true }
  }, [device, attempt])

  switch (boot.state) {
    case 'welcome': return <Welcome device={device} onReady={() => { setBoot({ state: 'opening' }); setAttempt(n => n + 1) }} />
    case 'damaged': return <Damaged device={device} onReady={() => { setBoot({ state: 'opening' }); setAttempt(n => n + 1) }} />
    case 'opening': return <main class="center"><p class="muted">Opening…</p></main>
    case 'failed':
      return (
        <main class="center">
          <h1>Could not open your data</h1>
          <p>{boot.message}</p>
          <p class="muted">Your data has not been touched. Close other tabs of this app and try again. Opening without syncing leaves your data alone and only forgets the relay address.</p>
          <button onClick={() => location.reload()}>Try again</button>
          {device.relayUrl() && <button onClick={() => { device.saveRelayUrl(''); location.reload() }}>Open without syncing</button>}
        </main>
      )
    case 'ready':
      return <App.Provider value={boot.context}><Shell /></App.Provider>
  }
}
