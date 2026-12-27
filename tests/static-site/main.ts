import { newOwnerSecret } from '../../src/evolu/secret.ts'
import { openTracker } from '../../src/evolu/tracker.ts'

// A stand-in for the real app: keeps its secret in localStorage, stores data on disk (OPFS), no relay.
const saved = localStorage.getItem('secret')
const secret = saved ? Uint8Array.from(saved.match(/../g)!.map(h => parseInt(h, 16))) : newOwnerSecret()
if (!saved) localStorage.setItem('secret', Array.from(secret, b => b.toString(16).padStart(2, '0')).join(''))

const tracker = await openTracker({ secret: secret as never, appName: 'StaticHostingCheck' })
if (location.hash === '#write') {
  history.replaceState(null, '', location.pathname) // so a reload does not write again
  await tracker.domain.goals.create({ domain: 'running', title: 'Survives a reload', metricKey: 'distance', direction: 'increase', target: 1, unit: 'km', startDay: '2026-12-01' })
}
const titles = (await tracker.domain.goals.list()).map(g => g.title)
document.getElementById('out')!.textContent = JSON.stringify({ titles, isolated: self.crossOriginIsolated, path: location.pathname })
;(window as any).ready = true
