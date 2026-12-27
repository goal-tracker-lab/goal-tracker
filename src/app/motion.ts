/** How the app moves between screens. Everything goes through `navigate`, so there is one place that decides how. */
export type Move = 'tab-forward' | 'tab-back' | 'push' | 'pop' | 'fade'

export const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

let live = 0

/**
 * Runs `update` (which changes what is on screen) inside a same-document view transition when the browser has them,
 * and plainly otherwise. The page root carries `data-vt` while it runs, which the stylesheet turns into the animation,
 * and `vt-live`, which makes glass layers opaque (WebKit drops backdrop blur during a transition). A newer
 * navigation skips the older transition but both updates still run.
 */
export async function navigate(move: Move, update: () => void): Promise<void> {
  const root = document.documentElement
  if (typeof document.startViewTransition !== 'function') { update(); return }
  live++
  root.dataset.vt = move
  root.classList.add('vt-live')
  try {
    // Rendering is paused inside the callback, so wait on a timer (animation frames do not fire) for the update to land.
    await document.startViewTransition(async () => { update(); await new Promise<void>(resolve => setTimeout(resolve, 0)) }).finished
  } catch {
    // Skipped by a newer transition, or the update threw: either way the page is already in its final state.
  } finally {
    if (--live === 0) { delete root.dataset.vt; root.classList.remove('vt-live') }
  }
}

/** Jumps to the top at once. `smooth` would inherit page-level scroll behaviour and look like a whoosh mid-transition. */
export const scrollTop = () => window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior })
