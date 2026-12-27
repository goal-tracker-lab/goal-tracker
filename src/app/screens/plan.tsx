import { useState } from 'preact/hooks'
import { useApp, useData } from '../context.ts'
import { describeError } from '../format.ts'
import { Sheet } from '../sheet.tsx'
import { useToast } from '../toast.tsx'
import { dayLabel, miles } from '../running/format.ts'
import { loadPlanView, loadRunList, loadSettings, startPlan, type SessionRow } from '../running/model.ts'
import { Screen, Show, today, useAction } from '../ui.tsx'

type Free = { id: string; day: string; miles: number | undefined }[]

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
  const starting = useAction()
  const [chosen, setChosen] = useState<number | undefined>()
  const [openId, setOpenId] = useState<string | undefined>()
  return (
    <Screen title="Plan">
      {error && <p class="error" role="alert">{error}</p>}
      <Show data={view}>{({ plan, settings, free }) => {
        if (plan.state === 'none') {
          return (
            <form class="card" onSubmit={e => {
              e.preventDefault()
              const start = String(new FormData(e.currentTarget as HTMLFormElement).get('start'))
              void starting.run(() => tracker.store.batch(() => startPlan(tracker.domain, start)))
            }}>
              <h2>Eight-week treadmill rebuild</h2>
              <p class="muted">Two phases of easy aerobic work, then builds and sharpening, with lifting alongside. Start it from one device only.</p>
              <label>Start date<input name="start" type="date" required defaultValue={settings.planStart} /></label>
              {starting.error && <p class="error" role="alert">{starting.error}</p>}
              <button class="primary" type="submit" disabled={starting.saving}>Start the plan</button>
            </form>
          )
        }
        const week = plan.weeks[(chosen ?? plan.currentWeek) - 1] ?? plan.weeks[0]!
        const sheet = week.sessions.find(s => s.id === openId)
        return (
          <>
            <p class="muted">{plan.title} · started {dayLabel(plan.startDay)} · week {plan.currentWeek} of 8</p>
            <div class="weekstrip" role="group" aria-label="Weeks">
              {plan.weeks.map(w => {
                const required = w.sessions.filter(s => !s.optional)
                const done = required.length > 0 && required.every(s => s.done)
                return (
                  <button key={w.week} class={`weekchip${w.week === week.week ? ' on' : ''}${w.week === plan.currentWeek ? ' now' : ''}${done ? ' complete' : ''}`}
                    aria-pressed={w.week === week.week} aria-label={`Week ${w.week}${w.week === plan.currentWeek ? ', this week' : ''}${done ? ', done' : ''}`}
                    onClick={() => setChosen(w.week)}>
                    <span class="n">{done && w.week !== week.week ? '✓' : w.week}</span>
                  </button>
                )
              })}
            </div>
            <h2 class="week-title">Week {week.week} · {week.phase}<span class="week-sum"> {week.sessions.filter(s => !s.optional && s.done).length} of {week.sessions.filter(s => !s.optional).length} done</span></h2>
            <ul class="list sessions">
              {week.sessions.map(s => <li key={s.id}><SessionRowView session={s} onOpen={() => setOpenId(s.id)} onError={setError} /></li>)}
            </ul>
            {sheet && <SessionSheet session={sheet} free={free} onClose={() => setOpenId(undefined)} />}
          </>
        )
      }}</Show>
    </Screen>
  )
}

/** One session as a card: a round check on the left, the title and target beside it; the rest is in the sheet. */
export function SessionRowView({ session, highlight, onOpen, onError }: { session: SessionRow; highlight?: boolean; onOpen(): void; onError(message: string): void }) {
  const { tracker } = useApp()
  return (
    <div class={`session-card${session.done ? ' done' : ''}${highlight ? ' next' : ''}`}>
      <label class="check">
        <input type="checkbox" checked={session.done} aria-label={`${session.title} done`}
          onChange={async e => {
            const box = e.currentTarget as HTMLInputElement
            try { await tracker.domain.slots.setDone(session.id, box.checked ? new Date().toISOString() : null); onError('') } catch (err) {
              box.checked = session.done // the write failed: show what is really saved
              onError(describeError(err))
            }
          }} />
      </label>
      <button class="session-open" onClick={onOpen}>
        {highlight && !session.done && <span class="up-next">Up next</span>}
        <span class="row-title">{session.title}{session.optional ? ' (optional)' : ''}{session.benchmark ? ' · benchmark' : ''}</span>
        <span class="row-sub">{session.target}</span>
        {session.run && <span class="row-sub linked">Linked run: {dayLabel(session.run.day)} · {miles(session.run.miles)}</span>}
      </button>
    </div>
  )
}

/** Everything about one session: what to do, and the run it is linked to (picked from a list, not a menu). */
export function SessionSheet({ session, free, onClose }: { session: SessionRow; free: Free; onClose(): void }) {
  const { tracker } = useApp()
  const toast = useToast()
  // The page behind a sheet is inert, so a failure is shown inside the sheet; a success closes it and says so on the page.
  const [error, setError] = useState('')
  const act = async (fn: () => Promise<void>, done: string, close: () => void) => {
    try { await fn(); setError(''); close(); toast(done) } catch (err) { setError(describeError(err)) }
  }
  return (
    <Sheet title={session.title} onClose={onClose}>{({ close }) => (
      <>
      <p class="label">{session.optional ? 'Optional' : 'Session'}{session.benchmark ? ' · benchmark' : ''}</p>
      <p class="big-target">{session.target}</p>
      {session.details && <p class="muted">{session.details}</p>}
      {session.lift && <p class="muted">Lifting: {session.lift}</p>}
      {session.run
        ? (
          <>
            <p class="muted">Linked run: {dayLabel(session.run.day)} · {miles(session.run.miles)}</p>
            <button onClick={() => act(() => tracker.domain.links.unlink(session.id, session.run!.id), 'Unlinked', close)}>Unlink</button>
          </>
        )
        : free.length > 0 && (
          <>
            <h3>Link a run</h3>
            <ul class="list">
              {free.map(r => (
                <li key={r.id}>
                  <button class="row" aria-label={`${dayLabel(r.day)} ${miles(r.miles)}, link a run to ${session.title}`}
                    onClick={() => act(() => tracker.domain.links.link(session.id, r.id), 'Linked', close)}>
                    <span class="row-title">{dayLabel(r.day)}</span>{' '}<span class="row-sub">{miles(r.miles)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      {error && <p class="error" role="alert">{error}</p>}
      </>
    )}</Sheet>
  )
}
