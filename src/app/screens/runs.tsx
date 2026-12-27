import { useMemo, useRef, useState } from 'preact/hooks'
import { findDuplicateRuns } from '../../running/duplicates.ts'
import { importBatch, readRun } from '../../running/import.ts'
import { attachManualLog, lifts, logManualRun, overlayOf, setOverlay, type Lift } from '../../running/overlay.ts'
import { useApp, useData } from '../context.ts'
import { describeError, plural } from '../format.ts'
import { thin, scaleSeries } from '../running/chart.ts'
import { dayLabel, duration, miles, pace, recoveryText, suggestSteadyWindow, zoneRows } from '../running/format.ts'
import { loadRunList, loadSettings, mergeCandidates, type RunRow } from '../running/model.ts'
import { parseInWorker } from '../running/parse-in-worker.ts'
import { Back, Show, today, useAction } from '../ui.tsx'

type View = { page: 'list' } | { page: 'run'; id: string } | { page: 'manual' }

export function Runs() {
  const [view, setView] = useState<View>({ page: 'list' })
  if (view.page === 'run') return <RunDetail id={view.id} onBack={() => setView({ page: 'list' })} />
  if (view.page === 'manual') return <ManualLog onDone={() => setView({ page: 'list' })} />
  return <RunList open={id => setView({ page: 'run', id })} manual={() => setView({ page: 'manual' })} />
}

function RunList({ open, manual }: { open(id: string): void; manual(): void }) {
  const runs = useData(async ({ domain }) => {
    const settings = await loadSettings(domain, today())
    return { rows: await loadRunList(domain, settings), duplicates: await findDuplicateRuns(domain) }
  })
  return (
    <>
      <h1>Runs</h1>
      <ImportFiles />
      <button onClick={manual}>Log a treadmill run by hand</button>
      <Show data={runs}>{({ rows, duplicates }) => (
        <>
          {duplicates.length > 0 && (
            <p class="notice" role="status">{plural(duplicates.length, 'run')} may be recorded twice (imported twice, for example from Apple Health and from Health Auto Export). Open one and remove it.</p>
          )}
          {rows.length === 0
            ? <p class="muted">No runs yet. Import a Health Auto Export file or an Apple Health export, or log one by hand.</p>
            : <ul class="list">{rows.map(r => <li key={r.id}><RunRowButton row={r} onOpen={() => open(r.id)} /></li>)}</ul>}
        </>
      )}</Show>
    </>
  )
}

function RunRowButton({ row, onOpen }: { row: RunRow; onOpen(): void }) {
  return (
    <button class="row" onClick={onOpen}>
      <span class="row-title">{dayLabel(row.day)}{row.origin === 'manual' ? ' · by hand' : ''}</span>
      <span class="row-sub">{miles(row.miles)} · {duration(row.seconds)} · {pace(row.pace)}{row.avgHr ? ` · ${Math.round(row.avgHr)} bpm` : ''}</span>
    </button>
  )
}

function ImportFiles() {
  const { tracker } = useApp()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  // Optional: leave out runs before this day (a multi-year Apple Health export is slow to read and mostly old).
  const [since, setSince] = useState('')
  return (
    <section aria-labelledby="import-h">
      <h2 id="import-h">Import</h2>
      <p class="muted">A Health Auto Export JSON file, or Apple Health's export.zip. Importing a file twice changes nothing.</p>
      <label>Only runs from (optional; empty reads the whole file)<input type="date" name="since" value={since} disabled={busy} onInput={e => setSince((e.currentTarget as HTMLInputElement).value)} /></label>
      <button disabled={busy} onClick={() => input.current?.click()}>{busy ? 'Reading…' : 'Choose a file'}</button>
      <input ref={input} hidden type="file" data-testid="import-file" accept=".json,.zip,.xml,application/json,application/zip,text/xml" onChange={async e => {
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
        } catch (err) {
          setMessage(''); setError(describeError(err))
        } finally {
          setBusy(false)
        }
      }} />
      {message && <p role="status" data-testid="import-message">{message}</p>}
      {error && <p class="error" role="alert">{error}</p>}
    </section>
  )
}

interface RunDetailData { row: RunRow; hr: { t: number; bpm: number }[]; overlay: Awaited<ReturnType<typeof overlayOf>>; mergeWith: RunRow[] }

function RunDetail({ id, onBack }: { id: string; onBack(): void }) {
  const data = useData<RunDetailData | undefined>(async ({ domain }) => {
    const settings = await loadSettings(domain, today())
    const rows = await loadRunList(domain, settings)
    const row = rows.find(r => r.id === id)
    if (!row) return undefined
    const run = await readRun(domain, id)
    return { row, hr: run?.facts.hr ?? [], overlay: await overlayOf(domain, id), mergeWith: mergeCandidates(rows, row) }
  }, [id])
  return (
    <>
      <Back onClick={onBack}>Runs</Back>
      <Show data={data}>{value => value ? <RunBody id={id} value={value} onBack={onBack} /> : <p>This run was removed.</p>}</Show>
    </>
  )
}

function RunBody({ id, value, onBack }: { id: string; value: RunDetailData; onBack(): void }) {
  const { tracker } = useApp()
  const { row, hr, overlay, mergeWith } = value
  const [error, setError] = useState('')
  const [confirmRemove, setConfirmRemove] = useState(false)
  const chart = scaleSeries(thin(hr.map(p => ({ x: p.t, y: p.bpm })), 300), { width: 320, height: 110, pad: 6 })
  const recovery = recoveryText(row.recovery1, row.recovery2)
  const zones = row.zones && zoneRows(row.zones)
  const suggested = suggestSteadyWindow(row.elapsed)
  const number = (v: string) => (v.trim() === '' ? undefined : Number(v))
  return (
    <>
      <h1>{dayLabel(row.day)}</h1>
      <dl class="facts">
        <dt>Distance</dt><dd>{miles(row.miles)}</dd>
        <dt>Time</dt><dd>{duration(row.seconds)}</dd>
        <dt>Pace</dt><dd>{pace(row.pace)}</dd>
        <dt>Heart rate</dt><dd>{row.avgHr ? `${Math.round(row.avgHr)} avg${row.maxHr ? ` · ${Math.round(row.maxHr)} max` : ''}` : '—'}</dd>
        {recovery && <><dt>Recovery</dt><dd>{recovery}</dd></>}
        {row.cadence !== undefined && <><dt>Cadence</dt><dd>{Math.round(row.cadence)} spm</dd></>}
        {row.steady && <><dt>Steady window</dt><dd>{Math.round(row.steady.avg)} bpm · drift {row.steady.drift.toFixed(1)}% · efficiency {row.steady.efficiency.toFixed(2)}</dd></>}
        {row.pctZone2 !== undefined && <><dt>Zone 2</dt><dd>{Math.round(row.pctZone2)}%{row.zones?.unclassified ? ' of classified time' : ''}</dd></>}
      </dl>
      {row.steadyNote && <p class="muted" data-testid="steady-note">{row.steadyNote}</p>}
      {zones && row.zones && (
        <section aria-labelledby="zones-h" data-testid="zones">
          <h2 id="zones-h">Heart-rate zones</h2>
          <div class="zonebar" aria-hidden="true">{zones.map(z => z.seconds > 0 && <span key={z.zone} class={`z${z.zone}`} style={{ flexGrow: z.seconds }} />)}</div>
          <ul class="zones">
            {zones.map(z => (
              <li key={z.zone}>
                <span class={`swatch z${z.zone}`} aria-hidden="true" />
                <span>Zone {z.zone} <span class="muted">{z.range} bpm</span></span>
                <span>{duration(z.seconds)} · {z.percent}%</span>
              </li>
            ))}
          </ul>
          {row.zones.unclassified > 0 && (
            <p class="muted">{duration(zones.reduce((sum, zone) => sum + zone.seconds, 0))} classified · {duration(row.zones.unclassified)} unclassified from this import.</p>
          )}
        </section>
      )}
      {chart.points.length > 1 && (
        <section aria-label="Heart rate during the run">
          <svg viewBox="0 0 320 110" class="chart" role="img" aria-label={`Heart rate, ${Math.min(...hr.map(p => p.bpm))} to ${Math.max(...hr.map(p => p.bpm))} bpm`}>
            <path d={chart.d} fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
          </svg>
          <p class="muted">Heart rate through the run, {Math.min(...hr.map(p => p.bpm))} to {Math.max(...hr.map(p => p.bpm))} bpm.</p>
        </section>
      )}
      <form class="card" onSubmit={async e => {
        e.preventDefault()
        const f = new FormData(e.currentTarget as HTMLFormElement)
        try {
          const from = number(String(f.get('from'))), to = number(String(f.get('to')))
          await setOverlay(tracker.domain, id, {
            mph: number(String(f.get('mph'))), incline: number(String(f.get('incline'))), miles: number(String(f.get('miles'))),
            steadyFrom: from === undefined ? undefined : from * 60, steadyTo: to === undefined ? undefined : to * 60,
            lift: String(f.get('lift')) as Lift, notes: String(f.get('notes')),
          })
          setError('')
        } catch (err) { setError(describeError(err)) }
      }}>
        <h2>Treadmill details</h2>
        <div class="two">
          <label>Speed (mph)<input name="mph" inputMode="decimal" defaultValue={overlay.mph ?? ''} /></label>
          <label>Incline (%)<input name="incline" inputMode="decimal" defaultValue={overlay.incline ?? ''} /></label>
        </div>
        <label>Distance override (mi)<input name="miles" inputMode="decimal" defaultValue={overlay.miles ?? ''} /></label>
        <div class="two">
          <label>Steady from (min)<input name="from" inputMode="decimal" defaultValue={overlay.steadyFrom === undefined ? '' : overlay.steadyFrom / 60} /></label>
          <label>Steady to (min)<input name="to" inputMode="decimal" defaultValue={overlay.steadyTo === undefined ? '' : overlay.steadyTo / 60} /></label>
        </div>
        {suggested && (
          <button type="button" onClick={e => {
            const form = (e.currentTarget as HTMLButtonElement).form!
            ;(form.elements.namedItem('from') as HTMLInputElement).value = String(suggested.from)
            ;(form.elements.namedItem('to') as HTMLInputElement).value = String(suggested.to)
          }}>Fill the steady window ({suggested.from}–{suggested.to} min)</button>
        )}
        <label>Lifting that day
          <select name="lift" defaultValue={overlay.lift}>{Object.entries(lifts).map(([k, label]) => <option value={k}>{label}</option>)}</select>
        </label>
        <label>Notes<textarea name="notes" rows={3} defaultValue={overlay.notes} /></label>
        {error && <p class="error" role="alert">{error}</p>}
        <button class="primary" type="submit">Save details</button>
      </form>
      {mergeWith.length > 0 && (
        <section class="card" aria-labelledby="merge-h">
          <h2 id="merge-h">{row.origin === 'manual' ? 'Same workout as an imported run?' : 'Add a hand log to this run?'}</h2>
          <p class="muted">
            {row.origin === 'manual'
              ? 'Merging adds your treadmill details, notes and the distance you typed (as a distance override you can change) to the imported run, which keeps its other numbers, and removes this hand log.'
              : 'Merging adds the hand log\'s treadmill details, notes and typed distance (as a distance override you can change) to this run, which keeps its other numbers, and removes the hand log.'}
          </p>
          {mergeWith.map(other => (
            <button key={other.id} onClick={async () => {
              try {
                await (row.origin === 'manual' ? attachManualLog(tracker.domain, other.id, id) : attachManualLog(tracker.domain, id, other.id))
                if (row.origin === 'manual') onBack() // this log is gone; an imported run's page refreshes itself
              } catch (err) { setError(describeError(err)) }
            }}>{row.origin === 'manual' ? `Merge into ${dayLabel(other.day)} · ${miles(other.miles)}` : `Merge hand log of ${dayLabel(other.day)} · ${duration(other.seconds)}`}</button>
          ))}
        </section>
      )}
      {!confirmRemove
        ? <button class="danger" onClick={() => setConfirmRemove(true)}>Remove this run…</button>
        : (
          <section class="card">
            <p>Remove this run? It will not come back if you import the same file again.</p>
            <button class="danger" onClick={() => { void tracker.domain.observations.remove(id).then(onBack, err => setError(describeError(err))) }}>Remove run</button>
            <button onClick={() => setConfirmRemove(false)}>Cancel</button>
          </section>
        )}
    </>
  )
}

function ManualLog({ onDone }: { onDone(): void }) {
  const { tracker } = useApp()
  const { saving, error, run } = useAction()
  // One key per form, so a second submit of the same form updates the same run instead of adding another.
  const key = useMemo(() => crypto.randomUUID(), [])
  return (
    <>
      <Back onClick={onDone}>Runs</Back>
      <h1>Log a run</h1>
      <form class="card" onSubmit={async e => {
        e.preventDefault()
        const f = new FormData(e.currentTarget as HTMLFormElement)
        const num = (name: string) => { const v = String(f.get(name)).trim(); return v === '' ? undefined : Number(v) }
        void run(async () => {
          const minutes = num('minutes')
          if (minutes === undefined || !Number.isFinite(minutes) || minutes <= 0 || minutes > 2880) throw new Error('Enter the time in minutes.')
          const day = String(f.get('day'))
          if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Choose the day of the run.')
          const miles = num('miles')
          await logManualRun(tracker.domain, {
            key, day, seconds: Math.round(minutes * 60), ...(miles === undefined ? {} : { miles }),
            overlay: { mph: num('mph'), incline: num('incline'), lift: String(f.get('lift')) as Lift, notes: String(f.get('notes')) },
          })
          onDone()
        })
      }}>
        <label>Day<input name="day" type="date" required defaultValue={today()} /></label>
        <div class="two">
          <label>Minutes<input name="minutes" inputMode="decimal" required /></label>
          <label>Miles<input name="miles" inputMode="decimal" /></label>
        </div>
        <div class="two">
          <label>Speed (mph)<input name="mph" inputMode="decimal" /></label>
          <label>Incline (%)<input name="incline" inputMode="decimal" /></label>
        </div>
        <label>Lifting that day
          <select name="lift">{Object.entries(lifts).map(([k, label]) => <option value={k}>{label}</option>)}</select>
        </label>
        <label>Notes<textarea name="notes" rows={3} /></label>
        {error && <p class="error" role="alert">{error}</p>}
        <button class="primary" type="submit" disabled={saving}>Save run</button>
      </form>
    </>
  )
}

