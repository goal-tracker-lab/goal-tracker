import type { ComponentChildren } from 'preact'
import { useRef, useState } from 'preact/hooks'
import type { Loaded } from './context.ts'
import { describeError, localDay } from './format.ts'

/** Shows what a loader is doing; renders `children` with the value once it is ready. */
export function Show<T>({ data, children }: { data: Loaded<T>; children: (value: T) => ComponentChildren }) {
  if (data.state === 'loading') return <p class="muted" aria-busy="true">Loading…</p>
  if (data.state === 'failed') return <p class="error" role="alert">{describeError(data.error)}</p>
  return <>{children(data.value)}</>
}

export function Back({ onClick, children = 'Back' }: { onClick(): void; children?: ComponentChildren }) {
  return <button class="back" onClick={onClick}>‹ {children}</button>
}

export function ProgressBar({ fraction, label }: { fraction: number; label: string }) {
  const percent = Math.round(Math.min(1, Math.max(0, fraction)) * 100)
  return <div class="bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><span style={{ width: `${percent}%` }} /></div>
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
