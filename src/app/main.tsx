import { render } from 'preact'
import { Root } from './root.tsx'
import './style.css'

render(<Root />, document.getElementById('app')!)

// Offline support. Registered after load so it never competes with the first paint.
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  addEventListener('load', () => { void navigator.serviceWorker.register('./sw.js').catch(() => {}) })
}
