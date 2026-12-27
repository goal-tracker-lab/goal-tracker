import { useEffect, useRef, useState } from 'preact/hooks'

export function AppUpdate() {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null)
  const [dismissed, setDismissed] = useState<ServiceWorker | null>(null)
  const [applying, setApplying] = useState(false)
  const selected = useRef<ServiceWorker | null>(null)
  const activationTimer = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') return
    const workers = navigator.serviceWorker
    let registration: ServiceWorkerRegistration | undefined
    let installing: ServiceWorker | null = null
    let disposed = false
    let checking = false

    const refresh = () => setWaiting(workers.controller ? registration?.waiting ?? null : null)
    const watchInstall = () => {
      installing?.removeEventListener('statechange', refresh)
      installing = registration?.installing ?? null
      installing?.addEventListener('statechange', refresh)
      refresh()
    }
    const check = () => {
      refresh()
      if (!registration || registration.installing || registration.waiting || checking ||
          document.visibilityState !== 'visible' || !navigator.onLine) return
      checking = true
      void registration.update().catch(() => {}).finally(() => { checking = false })
    }
    const onControllerChange = () => {
      // A different tab can apply an update. Only reload this document when its user chose Update now.
      if (selected.current && workers.controller === selected.current) location.reload()
      else refresh()
    }
    const register = async () => {
      // The Pages HTTP cache can keep an old sw.js for several minutes.
      const next = await workers.register('./sw.js', { updateViaCache: 'none' }).catch(() => undefined)
      if (disposed || !next) return
      registration = next
      next.addEventListener('updatefound', watchInstall)
      watchInstall()
      check()
    }

    workers.addEventListener('controllerchange', onControllerChange)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('pageshow', check)
    window.addEventListener('online', check)
    const onLoad = () => { void register() }
    if (document.readyState === 'complete') onLoad()
    else window.addEventListener('load', onLoad, { once: true })

    return () => {
      disposed = true
      window.removeEventListener('load', onLoad)
      window.removeEventListener('pageshow', check)
      window.removeEventListener('online', check)
      document.removeEventListener('visibilitychange', check)
      workers.removeEventListener('controllerchange', onControllerChange)
      registration?.removeEventListener('updatefound', watchInstall)
      installing?.removeEventListener('statechange', refresh)
      window.clearTimeout(activationTimer.current)
    }
  }, [])

  const apply = () => {
    if (!waiting || selected.current) return
    selected.current = waiting
    setApplying(true)
    const reset = () => { selected.current = null; setApplying(false) }
    try {
      waiting.postMessage('apply-update')
      activationTimer.current = window.setTimeout(reset, 10_000)
    } catch {
      reset()
    }
  }

  const show = applying || (waiting && waiting !== dismissed)
  return <div class="update-region" aria-live="polite">
    {show && <div class="update-banner">
      <span>{applying ? 'Updating Goal Tracker…' : 'App update ready'}</span>
      <button type="button" class="plain" disabled={applying} onClick={() => setDismissed(waiting)}>Later</button>
      <button type="button" class="primary" disabled={applying} onClick={apply}>Update now</button>
    </div>}
  </div>
}
