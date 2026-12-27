import { useState } from 'preact/hooks'
import { useApp, useData } from '../context.ts'
import { describeError } from '../format.ts'
import { dayLabel, miles } from '../running/format.ts'
import { loadPlanView, loadRunList, loadSettings, startPlan, type SessionRow } from '../running/model.ts'
import { Show, today } from '../ui.tsx'

export function Plan() {
  const { tracker } = useApp()
  const view = useData(async ({ domain }) => {
    const settings = await loadSettings(domain, today())
    const plan = await loadPlanView(domain, settings, today())
    // Runs that no session has claimed yet, newest first: what a session can be linked to.
    const claimed = plan.state === 'active' ? new Set(plan.weeks.flatMap(w => w.sessions.flatMap(s => (s.run ? [s.run.id] : [])))) : new Set<string>()
    const free = (await loadRunList(domain, settings)).filter(r => !claimed.has(r.id)).slice(0, 20)
    return { plan, settings, free }
  })
  const [error, setError] = useState('')
  return (
    <>
      <h1>Plan</h1>
      {error && <p class="error" role="alert">{error}</p>}
      <Show data={view}>{({ plan, settings, free }) => plan.state === 'none' ? (
        <form class="card" onSubmit={async e => {
          e.preventDefault()
          try { await tracker.store.batch(() => startPlan(tracker.domain, String(new FormData(e.currentTarget as HTMLFormElement).get('start')))); setError('') } catch (err) { setError(describeError(err)) }
        }}>
          <h2>Eight-week treadmill rebuild</h2>
          <p class="muted">Two phases of easy aerobic work, then builds and sharpening, with lifting alongside. Start it from one device only.</p>
          <label>Start date<input name="start" type="date" required defaultValue={settings.planStart} /></label>
          <button class="primary" type="submit">Start the plan</button>
        </form>
      ) : (
        <>
          <p class="muted">{plan.title} · from {dayLabel(plan.startDay)} · week {plan.currentWeek} of 8</p>
          {plan.weeks.map(w => (
            <details key={w.week} open={w.week === plan.currentWeek}>
              <summary>Week {w.week} · {w.phase}</summary>
              <ul class="list">{w.sessions.map(s => <li key={s.id}><Session session={s} free={free} onError={setError} /></li>)}</ul>
            </details>
          ))}
        </>
      )}</Show>
    </>
  )
}

export function Session({ session, free, onError }: {
  session: SessionRow; free: { id: string; day: string; miles: number | undefined }[]; onError(message: string): void
}) {
  const { tracker } = useApp()
  const act = async (fn: () => Promise<void>) => { try { await fn() } catch (err) { onError(describeError(err)) } }
  return (
    <div class={`session${session.done ? ' done' : ''}`}>
      <label class="check">
        <input type="checkbox" checked={session.done} aria-label={`${session.title} done`}
          onChange={async e => {
            const box = e.currentTarget as HTMLInputElement
            try { await tracker.domain.slots.setDone(session.id, box.checked ? new Date().toISOString() : null) } catch (err) {
              box.checked = session.done // the write failed: show what is really saved
              onError(describeError(err))
            }
          }} />
        <span class="row-title">{session.title}{session.optional ? ' (optional)' : ''}{session.benchmark ? ' · benchmark' : ''}</span>
      </label>
      <p class="row-sub">{session.target}</p>
      {session.details && <p class="muted">{session.details}</p>}
      {session.run
        ? (
          <p class="muted">Linked run: {dayLabel(session.run.day)} · {miles(session.run.miles)}{' '}
            <button class="inline" onClick={() => act(() => tracker.domain.links.unlink(session.id, session.run!.id))}>Unlink</button>
          </p>
        )
        : free.length > 0 && (
          <select aria-label={`Link a run to ${session.title}`} value="" onChange={e => {
            const runId = (e.currentTarget as HTMLSelectElement).value
            if (runId) void act(() => tracker.domain.links.link(session.id, runId))
          }}>
            <option value="">Link a run…</option>
            {free.map(r => <option value={r.id}>{dayLabel(r.day)} · {miles(r.miles)}</option>)}
          </select>
        )}
    </div>
  )
}
