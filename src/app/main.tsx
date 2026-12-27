import { render } from 'preact'
import { Root } from './root.tsx'
import './styles/tokens.css'
import './styles/base.css'
import './styles/chrome.css'
import './styles/components.css'
import './styles/motion.css'

render(<Root />, document.getElementById('app')!)

// iOS only shows :active (the pressed state) when the page has a touch listener.
document.addEventListener('touchstart', () => {}, { passive: true })

// Offline support. Registered after load so it never competes with the first paint.
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  addEventListener('load', () => { void navigator.serviceWorker.register('./sw.js').catch(() => {}) })
}
