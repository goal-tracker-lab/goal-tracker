import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { Loaded } from './context.ts'
import { describeError, localDay } from './format.ts'
import { Icon } from './icons.tsx'

/** Shows what a loader is doing; renders `children` with the value once it is ready. */
export function Show<T>({ data, children, fallback }: { data: Loaded<T>; children: (value: T) => ComponentChildren; fallback?: ComponentChildren }) {
  if (data.state === 'loading') return <>{fallback}<p class="sr-only" role="status" aria-busy="true">Loading…</p></>
  if (data.state === 'failed') return <p class="error" role="alert">{describeError(data.error)}</p>
  return <>{children(data.value)}</>
}

/** The screen's header: a top bar that shows the title once the large one scrolls away, then the large title itself. */
export function Screen({ title, eyebrow, back, actions, children }: {
  title: string; eyebrow?: string; back?: { label: string; onClick(): void }; actions?: ComponentChildren; children?: ComponentChildren
}) {
  // A screen swap removes the button that was tapped, which drops keyboard and VoiceOver focus to the page. Put it on the
  // new title then; leave it alone when something else already has it.
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    const active = document.activeElement
    if (!active || active === document.body) heading.current?.focus({ preventScroll: true })
  }, [])
  return (
    <>
      <header class="top">
        <div class="top-bar">
          {back ? <button class="back" aria-label={`Back to ${back.label}`} onClick={back.onClick}><Icon name="back" size={22} />{back.label}</button> : <span />}
          <span class="top-title" aria-hidden="true">{title}</span>
          <span />
        </div>
      </header>
      <div class="large">
        <div>
          {eyebrow && <div class="eyebrow">{eyebrow}</div>}
          <h1 ref={heading} tabIndex={-1}>{title}</h1>
        </div>
        {actions && <div class="actions">{actions}</div>}
      </div>
      <div class="reveal">{children}</div>
    </>
  )
}

/** A progress ring with a number in the middle; it fills from empty when it first appears. */
export function Ring({ fraction, label, size = 74, children }: { fraction: number; label: string; size?: number; children?: ComponentChildren }) {
  const percent = Math.round(Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0)) * 100)
  return (
    <svg class="ring" viewBox="0 0 74 74" role="img" aria-label={`${label}: ${percent}%`} style={{ '--size': `${size}px` }}>
      <circle class="track" cx="37" cy="37" r="30" pathLength="100" />
      <circle class={percent === 0 ? 'fg empty' : 'fg'} cx="37" cy="37" r="30" pathLength="100" style={{ '--p': percent }} />
      {children && <text x="37" y="43" text-anchor="middle" font-size="19">{children}</text>}
    </svg>
  )
}

export const today = () => localDay(new Date())

/**
 * Runs one action at a time for a screen: a second tap while the first is still saving does nothing, and a failure
 * becomes a message instead of an unhandled rejection. `saving` is for disabling the button.
 */
export function useAction() {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const locked = useRef(false)
  const run = async (work: () => Promise<void>) => {
    if (locked.current) return
    locked.current = true
    setSaving(true)
    setError('')
    try { await work() } catch (err) { setError(describeError(err)) } finally { locked.current = false; setSaving(false) }
  }
  return { saving, error, run }
}
