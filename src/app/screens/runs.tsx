import { useMemo, useRef, useState } from 'preact/hooks'
import { findDuplicateRuns } from '../../running/duplicates.ts'
import { importBatch, readRun } from '../../running/import.ts'
import { attachManualLog, lifts, logManualRun, overlayOf, setOverlay, type Lift } from '../../running/overlay.ts'
import { useApp, useData } from '../context.ts'
import { describeError, plural } from '../format.ts'
import { thin, scaleSeries } from '../running/chart.ts'
import { dayLabel, duration, miles, pace, paceParts, recoveryText, suggestSteadyWindow, zoneRows } from '../running/format.ts'
import { loadRunList, loadSettings, mergeCandidates, type RunRow } from '../running/model.ts'
import { parseInWorker } from '../running/parse-in-worker.ts'
import { Icon } from '../icons.tsx'
import { navigate } from '../motion.ts'
import { ActionSheet, Sheet } from '../sheet.tsx'
import { useImporter } from '../importer.tsx'
import { useToast } from '../toast.tsx'
import { Screen, Show, today, useAction } from '../ui.tsx'
import { ZoneBar } from '../zones.tsx'

type View = { page: 'list' } | { page: 'run'; id: string } | { page: 'manual' }

export function Runs() {
  const [view, setView] = useState<View>({ page: 'list' })
  const to = (move: 'push' | 'pop', next: View) => void navigate(move, () => setView(next))
  const list = () => to('pop', { page: 'list' })
  if (view.page === 'run') return <RunDetail id={view.id} onBack={list} />
  if (view.page === 'manual') return <ManualLog onDone={list} />
  return <RunList open={id => to('push', { page: 'run', id })} manual={() => to('push', { page: 'manual' })} />
}

function RunList({ open, manual }: { open(id: string): void; manual(): void }) {
  const runs = useData(async ({ domain }) => {
    const settings = await loadSettings(domain, today())
    return { rows: await loadRunList(domain, settings), duplicates: await findDuplicateRuns(domain) }
  })
  const importer = useImporter()
  const [sheet, setSheet] = useState(false)
  return (
    <Screen title="Runs" actions={
      <>
        <button class="small" onClick={() => setSheet(true)}>Import</button>
        <button class="primary small icon-only" aria-label="Log a treadmill run by hand" onClick={manual}><Icon name="plus" size={22} /></button>
      </>
    }>
      {(importer.message || importer.error) && (
        <section class={importer.error ? 'import-card bad' : 'import-card'}>
          {importer.message && <p role="status" data-testid="import-message">{importer.message}</p>}
          {importer.error && <p class="error" role="alert">{importer.error}</p>}
        </section>
      )}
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
      {sheet && (
        <Sheet title="Import runs" onClose={() => setSheet(false)}>{({ close }) => (
          <>
            <p class="muted">A Health Auto Export JSON file, or Apple Health's export.zip. Importing a file twice changes nothing.</p>
            <label>Only runs from (optional; empty reads the whole file)
              <input type="date" name="since" value={importer.since} disabled={importer.busy} onInput={e => importer.setSince((e.currentTarget as HTMLInputElement).value)} />
            </label>
            {/* A real tap on a label inside the dialog opens the picker; the page behind a modal is inert and a script click on it may not. */}
            <label class="filebutton" aria-disabled={importer.busy}>
              {importer.busy ? 'Reading…' : 'Choose a file'}
              <input type="file" class="sr-only" data-testid="import-file" disabled={importer.busy} accept=".json,.zip,.xml,application/json,application/zip,text/xml"
                onChange={e => { void importer.onFile(e); close() }} />
            </label>
          </>
        )}</Sheet>
      )}
    </Screen>
  )
}

function RunRowButton({ row, onOpen }: { row: RunRow; onOpen(): void }) {
  const zones = row.zones && zoneRows(row.zones)
  return (
    <button class="row run-row" onClick={onOpen}>
      <span class="row-text">
        <span class="row-title">{dayLabel(row.day)}{row.origin === 'manual' ? ' · by hand' : ''}</span>
        <span class="row-sub">{duration(row.seconds)} · {pace(row.pace)}{row.avgHr ? ` · ${Math.round(row.avgHr)} bpm` : ''}</span>
      </span>
      <span class="row-num num" aria-label={miles(row.miles)}>{row.miles === undefined ? '—' : row.miles.toFixed(2)}<small>mi</small></span>
      {zones && <ZoneBar rows={zones} thin />}
    </button>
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
    <Show data={data} fallback={<Screen title="" back={{ label: 'Runs', onClick: onBack }} />}>{value => value
      ? <RunBody id={id} value={value} onBack={onBack} />
      : <Screen title="Run" back={{ label: 'Runs', onClick: onBack }}><p>This run was removed.</p></Screen>}</Show>
  )
}

function RunBody({ id, value, onBack }: { id: string; value: RunDetailData; onBack(): void }) {
  const { tracker } = useApp()
  const toast = useToast()
  const { row, hr, overlay, mergeWith } = value
  const [error, setError] = useState('')
  const [confirmRemove, setConfirmRemove] = useState(false)
  const chart = scaleSeries(thin(hr.map(p => ({ x: p.t, y: p.bpm })), 300), { width: 320, height: 110, pad: 6 })
  const area = chart.points.length > 1 ? `${chart.d} L${chart.points.at(-1)![0]},110 L${chart.points[0]![0]},110 Z` : ''
  const recovery = recoveryText(row.recovery1, row.recovery2)
  const zones = row.zones && zoneRows(row.zones)
  const suggested = suggestSteadyWindow(row.elapsed)
  const number = (v: string) => (v.trim() === '' ? undefined : Number(v))
  return (
    <Screen title={dayLabel(row.day)} eyebrow={row.origin === 'manual' ? 'Logged by hand' : 'Run'} back={{ label: 'Runs', onClick: onBack }}>
      <section class="run-hero" data-testid="run-hero">
        <div class="stats">
          <div><span class="num hero-num">{row.miles === undefined ? '—' : row.miles.toFixed(2)}</span>{row.miles !== undefined && <span class="unit">mi</span>}<span class="cap">Distance</span></div>
          <div><span class="num big-num">{paceParts(row.pace).value}</span><span class="unit">{paceParts(row.pace).unit}</span><span class="cap">Pace</span></div>
          <div><span class="num big-num">{duration(row.seconds)}</span><span class="cap">Time</span></div>
        </div>
        <span class="sr-only">{miles(row.miles)}, {duration(row.seconds)}, {pace(row.pace)}</span>
      </section>
      <dl class="facts card">
        <dt>Heart rate</dt><dd>{row.avgHr ? `${Math.round(row.avgHr)} avg${row.maxHr ? ` · ${Math.round(row.maxHr)} max` : ''}` : '—'}</dd>
        {recovery && <><dt>Recovery</dt><dd>{recovery}</dd></>}
        {row.cadence !== undefined && <><dt>Cadence</dt><dd>{Math.round(row.cadence)} spm</dd></>}
        {row.steady && <><dt>Steady window</dt><dd>{Math.round(row.steady.avg)} bpm · drift {row.steady.drift.toFixed(1)}% · efficiency {row.steady.efficiency.toFixed(2)}</dd></>}
        {row.pctZone2 !== undefined && !zones && <><dt>Zone 2</dt><dd>{Math.round(row.pctZone2)}%</dd></>}
      </dl>
      {row.steadyNote && <p class="muted" data-testid="steady-note">{row.steadyNote}</p>}
      {zones && row.zones && (
        <section aria-labelledby="zones-h" data-testid="zones">
          <h2 id="zones-h">Heart-rate zones</h2>
          <ZoneBar rows={zones} />
          <ul class="zones">
            {zones.map(z => (
              <li key={z.zone} class={z.seconds === 0 ? 'none' : undefined}>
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
            <defs><linearGradient id="chart-fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".35" /><stop offset="1" stop-color="currentColor" stop-opacity="0" /></linearGradient></defs>
            <path class="area" d={area} />
            <path d={chart.d} fill="none" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />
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
          toast('Saved')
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
        <fieldset class="choices segmented">
          <legend>Lifting that day</legend>
          {Object.entries(lifts).map(([k, label]) => <label key={k} class="choice"><input type="radio" name="lift" value={k} defaultChecked={overlay.lift === k} /><span>{label}</span></label>)}
        </fieldset>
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
                toast('Merged')
                if (row.origin === 'manual') onBack() // this log is gone; an imported run's page refreshes itself
              } catch (err) { setError(describeError(err)) }
            }}>{row.origin === 'manual' ? `Merge into ${dayLabel(other.day)} · ${miles(other.miles)}` : `Merge hand log of ${dayLabel(other.day)} · ${duration(other.seconds)}`}</button>
          ))}
        </section>
      )}
      <button class="danger" onClick={() => setConfirmRemove(true)}>Remove this run…</button>
      {confirmRemove && (
        <ActionSheet title="Remove this run?" message="It will not come back if you import the same file again." onClose={() => setConfirmRemove(false)}
          actions={[{ label: 'Remove run', destructive: true, run: async () => { await tracker.domain.observations.remove(id); onBack() } }]} />
      )}
    </Screen>
  )
}

function ManualLog({ onDone }: { onDone(): void }) {
  const { tracker } = useApp()
  const toast = useToast()
  const { saving, error, run } = useAction()
  // One key per form, so a second submit of the same form updates the same run instead of adding another.
  const key = useMemo(() => crypto.randomUUID(), [])
  return (
    <Screen title="Log a run" back={{ label: 'Runs', onClick: onDone }}>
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
          toast('Run logged')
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
        <fieldset class="choices segmented">
          <legend>Lifting that day</legend>
          {Object.entries(lifts).map(([k, label]) => <label key={k} class="choice"><input type="radio" name="lift" value={k} defaultChecked={k === 'unknown'} /><span>{label}</span></label>)}
        </fieldset>
        <label>Notes<textarea name="notes" rows={3} /></label>
        {error && <p class="error" role="alert">{error}</p>}
        <button class="primary" type="submit" disabled={saving}>Save run</button>
      </form>
    </Screen>
  )
}

