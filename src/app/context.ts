import { createContext } from 'preact'
import { useContext, useEffect, useRef, useState } from 'preact/hooks'
import type { Tracker } from '../evolu/tracker.ts'
import { createLiveQuery } from './live-query.ts'
import type { createDeviceSettings } from './device.ts'

export interface AppContext {
  tracker: Tracker
  device: ReturnType<typeof createDeviceSettings>
  relayUrl: string | undefined
}

export const App = createContext<AppContext | undefined>(undefined)

export function useApp(): AppContext {
  const value = useContext(App)
  if (!value) throw new Error('useApp used outside the app')
  return value
}

export type Loaded<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'failed'; error: unknown }

/** Runs `load` now and again whenever the data changes (this device's writes or a sync), re-running when `deps` change. */
export function useData<T>(load: (tracker: Tracker) => Promise<T>, deps: readonly unknown[] = []): Loaded<T> {
  const { tracker } = useApp()
  const [result, setResult] = useState<Loaded<T>>({ state: 'loading' })
  // Reloads always use the newest `load`, which may close over props that changed since the effect started.
  const latest = useRef(load)
  latest.current = load
  useEffect(() => {
    setResult({ state: 'loading' })
    const live = createLiveQuery<T>({
      subscribe: listener => tracker.store.subscribe(listener),
      load: () => latest.current(tracker),
      onResult: value => setResult({ state: 'ready', value }),
      onError: error => setResult({ state: 'failed', error }),
    })
    void live.start()
    return () => live.dispose()
  }, [tracker, ...deps])
  return result
}
