import { createContext, type ComponentChildren } from 'preact'
import { useContext, useState } from 'preact/hooks'
import { importBatch } from '../running/import.ts'
import { useApp } from './context.ts'
import { describeError, plural } from './format.ts'
import { dayLabel } from './running/format.ts'
import { loadSettings } from './running/model.ts'
import { parseInWorker } from './running/parse-in-worker.ts'
import { useToast } from './toast.tsx'
import { today } from './ui.tsx'

/** Reading an exported file: what it is doing now (`message`), what went wrong (`error`), and the optional first day to read. */
function useImporterState() {
  const { tracker } = useApp()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  // Optional: leave out runs before this day (a multi-year Apple Health export is slow to read and mostly old).
  const [since, setSince] = useState('')
  const toast = useToast()
  const onFile = async (e: Event) => {
    const el = e.currentTarget as HTMLInputElement
    const file = el.files?.[0]
    el.value = ''
    if (!file) return
    setBusy(true); setError(''); setMessage('Reading the file…')
    try {
      const settings = await loadSettings(tracker.domain, today())
      const batch = await parseInWorker(file, since, setMessage)
      setMessage('Saving…')
      const s = await tracker.store.batch(() => importBatch(tracker.domain, batch, settings, (done, total) => { if (total > 20 && done % 10 === 0) setMessage(`Saving… ${done} of ${total} runs`) }))
      const skippedTypes = Object.entries(batch.skippedTypes ?? {}).sort((a, b) => b[1] - a[1])
      const more = skippedTypes.length > 5 ? `, and ${skippedTypes.length - 5} more kinds` : ''
      const skipped = skippedTypes.length ? ` Skipped other workouts: ${skippedTypes.slice(0, 5).map(([k, v]) => `${k} (${v})`).join(', ')}${more}.` : ''
      const from = since ? ` Runs before ${dayLabel(since)} were left out.` : ''
      setMessage(`Added ${plural(s.added, 'run')}, updated ${s.updated}${s.hidden ? `, ${s.hidden} you removed stayed removed` : ''}.${from}${skipped}`)
      toast('Import finished')
    } catch (err) {
      setMessage(''); setError(describeError(err)); toast('Import failed')
    } finally {
      setBusy(false)
    }
  }
  return { busy, message, error, since, setSince, onFile }
}

type Importer = ReturnType<typeof useImporterState>
const ImporterContext = createContext<Importer | undefined>(undefined)

/** Lives above the screens, so an import keeps going (and its result is kept) when the person moves to another tab. */
export function ImporterProvider({ children }: { children: ComponentChildren }) {
  return <ImporterContext.Provider value={useImporterState()}>{children}</ImporterContext.Provider>
}

export function useImporter(): Importer {
  const value = useContext(ImporterContext)
  if (!value) throw new Error('useImporter needs an ImporterProvider above it.')
  return value
}
