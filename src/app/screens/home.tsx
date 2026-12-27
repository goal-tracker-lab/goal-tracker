import { useState } from 'preact/hooks'
import { useApp, useData } from '../context.ts'
import { plural } from '../format.ts'
import { dayLabel, duration, miles, pace } from '../running/format.ts'
import { loadGoalCards, loadPlanView, loadRunList, loadSettings } from '../running/model.ts'
import { ProgressBar, Show, today } from '../ui.tsx'
import { Session } from './plan.tsx'

export function Home({ go }: { go(tab: 'runs' | 'goals' | 'plan'): void }) {
  const { relayUrl } = useApp()
  const [error, setError] = useState('')
  const data = useData(async ({ domain }) => {
    const settings = await loadSettings(domain, today())
    const runs = await loadRunList(domain, settings)
    const plan = await loadPlanView(domain, settings, today())
    const claimed = plan.state === 'active' ? new Set(plan.weeks.flatMap(w => w.sessions.flatMap(s => (s.run ? [s.run.id] : [])))) : new Set<string>()
    return {
      runs, plan, goals: (await loadGoalCards(domain, settings)).filter(c => c.goal.status === 'active'),
      free: runs.filter(r => !claimed.has(r.id)).slice(0, 20),
    }
  })
  return (
    <>
      <h1>Today</h1>
      {error && <p class="error" role="alert">{error}</p>}
      <Show data={data}>{({ runs, plan, goals, free }) => {
        const week = plan.state === 'active' ? plan.weeks[plan.currentWeek - 1] : undefined
        const open = week?.sessions.filter(s => !s.done) ?? []
        const last = runs[0]
        return (
          <>
            <p data-testid="counts" class="muted">{plural(goals.length, 'goal')} · {plural(runs.length, 'run')}</p>
            {week && (
              <section aria-labelledby="week-h">
                <h2 id="week-h">Week {week.week} · {week.phase}</h2>
                {open.length === 0 ? <p>All sessions this week are done.</p> : (
                  <ul class="list">{open.map(s => <li key={s.id}><Session session={s} free={free} onError={setError} /></li>)}</ul>
                )}
                <button onClick={() => go('plan')}>Open the plan</button>
              </section>
            )}
            {!week && <section><h2>Training plan</h2><p class="muted">An eight-week treadmill plan is ready when you are.</p><button onClick={() => go('plan')}>Set up the plan</button></section>}
            {last && (
              <section aria-labelledby="last-h">
                <h2 id="last-h">Latest run</h2>
                <p>{dayLabel(last.day)} · {miles(last.miles)} · {duration(last.seconds)} · {pace(last.pace)}</p>
                <button onClick={() => go('runs')}>All runs</button>
              </section>
            )}
            {!last && <section><h2>Runs</h2><p class="muted">Import a file to see your runs here.</p><button onClick={() => go('runs')}>Import runs</button></section>}
            {goals.length > 0 && (
              <section aria-labelledby="goals-h">
                <h2 id="goals-h">Goals</h2>
                {goals.slice(0, 3).map(c => (
                  <div key={c.goal.id} class="mini">
                    <span class="row-title">{c.goal.title}</span>
                    <span class="row-sub">{c.text}</span>
                    {c.progress.state === 'in-progress' && c.progress.fraction !== undefined && <ProgressBar fraction={c.progress.fraction} label={`Progress toward ${c.goal.title}`} />}
                  </div>
                ))}
                <button onClick={() => go('goals')}>All goals</button>
              </section>
            )}
          </>
        )
      }}</Show>
      <p class="muted">{relayUrl ? 'Syncing while the app is open.' : 'Not syncing: this device holds the only copy. Set a relay in Settings, or keep backups.'}</p>
    </>
  )
}
