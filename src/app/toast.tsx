import { createContext, type ComponentChildren } from 'preact'
import { useCallback, useContext, useEffect, useRef, useState } from 'preact/hooks'

const ToastContext = createContext<(message: string) => void>(() => {})

/** `const toast = useToast(); toast('Saved')`: a short confirmation that does not block anything. */
export const useToast = () => useContext(ToastContext)

export function ToastHost({ children }: { children: ComponentChildren }) {
  const [toast, setToast] = useState<{ id: number; text: string; leaving: boolean } | undefined>()
  const timers = useRef<ReturnType<typeof setTimeout>[]>([])
  const counter = useRef(0)
  const clear = () => { for (const t of timers.current) clearTimeout(t); timers.current = [] }
  const show = useCallback((text: string) => {
    clear()
    const id = ++counter.current
    setToast({ id, text, leaving: false })
    timers.current = [
      setTimeout(() => setToast(t => (t && t.id === id ? { ...t, leaving: true } : t)), 2400),
      setTimeout(() => setToast(t => (t && t.id === id ? undefined : t)), 2700),
    ]
  }, [])
  useEffect(() => clear, [])
  return (
    <ToastContext.Provider value={show}>
      {children}
      {/* The region exists before any message, so screen readers announce what is put into it. */}
      <div class="toast-region" role="status" aria-live="polite">
        {toast && <div key={toast.id} class={`toast${toast.leaving ? ' off' : ''}`} data-testid="toast">{toast.text}</div>}
      </div>
    </ToastContext.Provider>
  )
}
