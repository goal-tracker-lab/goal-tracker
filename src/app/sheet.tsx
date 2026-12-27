import type { ComponentChildren } from 'preact'
import { useEffect, useId, useRef, useState } from 'preact/hooks'
import { describeError } from './format.ts'
import { Icon } from './icons.tsx'
import { reducedMotion } from './motion.ts'

const closeMs = 300

/** How a drag ended: dismiss when it went far enough, or fast enough in the downward direction. */
export function shouldDismiss(distance: number, velocity: number): boolean {
  return distance > 110 || (distance > 24 && velocity > 0.6)
}

/**
 * A bottom sheet on a real <dialog>: the browser traps focus, makes the page behind it inert, handles Escape, and
 * puts focus back where it was. The component adds the motion (state class plus @starting-style, because either alone
 * misbehaves on iOS), drag to dismiss, and keeping clear of the on-screen keyboard.
 * Mount it to open it; it calls `onClose` after its exit animation, which is when the parent should unmount it.
 */
export function Sheet({ title, onClose, children }: {
  title: string; onClose(): void; children: ComponentChildren | ((sheet: { close(): void }) => ComponentChildren)
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [shown, setShown] = useState(false)
  const closing = useRef(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const titleId = useId()
  // Where the press began: dragging out of a text field and letting go over the dimmed area is not a tap on it.
  const pressed = useRef<EventTarget | null>(null)

  const close = () => {
    if (closing.current) return
    closing.current = true
    setShown(false)
    // With reduced motion the panel only fades (120 ms), so wait for that instead of cutting it off.
    closeTimer.current = setTimeout(() => {
      // Close the dialog itself first, while it is still on the page: that is what hands focus back to the opener.
      dialog.current?.close()
      onCloseRef.current()
    }, reducedMotion() ? 120 : closeMs)
  }

  useEffect(() => {
    const el = dialog.current!
    if (!el.open) el.showModal()
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => setShown(true)))
    const cancel = (event: Event) => { event.preventDefault(); close() }
    el.addEventListener('cancel', cancel)
    // The browser can also close a dialog without asking first (a second Escape, the Android back gesture): tell the parent
    // so it does not keep a hidden sheet "open" that no button can reopen.
    const closed = () => { if (!closing.current) { closing.current = true; setShown(false); onCloseRef.current() } }
    el.addEventListener('close', closed)
    // Follow the visual viewport so the sheet sits above the keyboard and never grows taller than what is visible.
    const vv = window.visualViewport
    const follow = () => {
      if (!vv) return
      el.style.setProperty('--kb', `${Math.max(0, window.innerHeight - vv.height - vv.offsetTop)}px`)
      el.style.setProperty('--vvh', `${vv.height}px`)
    }
    follow()
    vv?.addEventListener('resize', follow)
    vv?.addEventListener('scroll', follow)
    return () => {
      clearTimeout(closeTimer.current)
      cancelAnimationFrame(frame)
      el.removeEventListener('cancel', cancel)
      el.removeEventListener('close', closed)
      vv?.removeEventListener('resize', follow)
      vv?.removeEventListener('scroll', follow)
      if (el.open) el.close()
    }
  }, [])

  // Drag the header down to dismiss; the sheet follows the finger and springs back when released early.
  const drag = useRef<{ y: number; t: number; id: number } | undefined>(undefined)
  const move = (dy: number) => dialog.current?.style.setProperty('--dy', `${Math.max(0, dy)}px`)
  const onDown = (event: PointerEvent) => {
    // A tap on the Close or action button is a tap, not the start of a drag (capturing the pointer would swallow its click).
    if ((event.target as Element).closest('button')) return
    drag.current = { y: event.clientY, t: event.timeStamp, id: event.pointerId };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    dialog.current?.classList.add('dragging')
  }
  const onMove = (event: PointerEvent) => { if (drag.current) move(event.clientY - drag.current.y) }
  const onUp = (event: PointerEvent) => {
    const start = drag.current
    if (!start) return
    drag.current = undefined
    dialog.current?.classList.remove('dragging')
    // The system took the touch away (a long pull, an edge swipe): that is not a decision, so spring back.
    if (event.type === 'pointercancel') { move(0); return }
    const distance = event.clientY - start.y
    if (shouldDismiss(distance, distance / Math.max(1, event.timeStamp - start.t))) close()
    else move(0)
  }

  return (
    <dialog
      ref={dialog} class={`sheet${shown ? ' is-open' : ''}`} aria-labelledby={titleId}
      // A tap on the dimmed area outside the panel (the dialog box itself) closes it.
      onPointerDown={event => { pressed.current = event.target }}
      onClick={event => { if (event.target === event.currentTarget && pressed.current === event.currentTarget) close() }}
    >
      <div class="sheet-panel">
        <div class="sheet-head" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
          <span class="grabber" aria-hidden="true" />
          <div class="sheet-bar">
            <button class="plain" onClick={close} aria-label="Close"><Icon name="close" size={22} /></button>
            {/* The title takes focus when the sheet opens, so neither a button ring nor the keyboard appears by itself. */}
            <h2 id={titleId} tabIndex={-1} autofocus>{title}</h2>
            <span />
          </div>
        </div>
        <div class="sheet-body">{typeof children === 'function' ? children({ close }) : children}</div>
      </div>
    </dialog>
  )
}

/**
 * A short list of choices, for something that cannot be undone. Destructive choice first and in red, Cancel last,
 * as on iOS. Closes itself after a choice.
 */
export function ActionSheet({ title, message, actions, onClose }: {
  title: string; message?: string; onClose(): void
  actions: { label: string; destructive?: boolean; run(): void | Promise<void> }[]
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <Sheet title={title} onClose={onClose}>
      {({ close }) => (
        <>
          {message && <p class="muted">{message}</p>}
          {error && <p class="error" role="alert">{error}</p>}
          {actions.map(a => (
            <button key={a.label} class={a.destructive ? 'danger' : ''} disabled={busy} onClick={async () => {
              setBusy(true); setError('')
              try { await a.run(); close() } catch (e) { setError(describeError(e)) } finally { setBusy(false) }
            }}>{a.label}</button>
          ))}
          <button onClick={close}>Cancel</button>
        </>
      )}
    </Sheet>
  )
}
