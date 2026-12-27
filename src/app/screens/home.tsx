import { useState } from 'preact/hooks'
import { useApp, useData } from '../context.ts'
import { Icon } from '../icons.tsx'
import { plural } from '../format.ts'
import { dayLabel, duration, goalFraction, longDay, miles, paceParts, zoneRows } from '../running/format.ts'
import { loadGoalCards, loadPlanView, loadRunList, loadSettings } from '../running/model.ts'
import { Ring, Screen, Show, today } from '../ui.tsx'
import { ZoneBar } from '../zones.tsx'
import { SessionRowView, SessionSheet } from './plan.tsx'
import type { Tab } from './shell.tsx'

export function Home({ go }: { go(tab: Tab): void }) {
  const { relayUrl } = useApp()
  const [error, setError] = useState('')
  const [openId, setOpenId] = useState<string | undefined>()
  const data = useData(async ({ domain }) => {
    const settings = await loadSettings(domain, today())
    const [runs, plan, cards] = await Promise.all([loadRunList(domain, settings), loadPlanView(domain, settings, today()), loadGoalCards(domain, settings)])
    const claimed = plan.state === 'active' ? new Set(plan.weeks.flatMap(w => w.sessions.flatMap(s => (s.run ? [s.run.id] : [])))) : new Set<string>()
    return {
      runs, plan, goals: cards.filter(c => c.goal.status === 'active'),
      free: runs.filter(r => !claimed.has(r.id)).slice(0, 20),
    }
  })
  return (
    <Screen
      title="Today" eyebrow={longDay(today())}
      actions={<span class={`chip${relayUrl ? '' : ' warn'}`}><span class="dot" />{relayUrl ? 'Sync on' : 'This device only'}</span>}
    >
      {error && <p class="error" role="alert">{error}</p>}
      <Show data={data}>{({ runs, plan, goals, free }) => {
        const week = plan.state === 'active' ? plan.weeks[plan.currentWeek - 1] : undefined
        const required = week?.sessions.filter(s => !s.optional) ?? []
        const doneCount = required.filter(s => s.done).length
        const open = week?.sessions.filter(s => !s.done) ?? []
        const next = open.find(s => !s.optional) ?? open[0]
        const last = runs[0]
        const lastZones = last?.zones && zoneRows(last.zones)
        const sheet = week?.sessions.find(s => s.id === openId)
        return (
          <>
            <p data-testid="counts" class="muted">{plural(goals.length, 'goal')} · {plural(runs.length, 'run')}</p>

            {week && (
              <section aria-labelledby="week-h">
                <div class="week-head">
                  <Ring fraction={required.length ? doneCount / required.length : 0} label="Sessions done this week">{doneCount}/{required.length}</Ring>
                  <div>
                    <div class="label">Week {week.week} · {week.phase}</div>
                    <h2 id="week-h" class="big-num">{open.length === 0 ? 'Week complete' : `${plural(required.length - doneCount, 'session')} left`}</h2>
                    <div class="muted">{open.length === 0 ? 'Everything this week is done.' : `Tap a session for its details.${open.some(s => s.optional) ? ' One is optional.' : ''}`}</div>
                  </div>
                </div>
                {open.length > 0 && (
                  <ul class="list sessions">
                    {open.map(s => <li key={s.id}><SessionRowView session={s} highlight={s.id === next?.id} onOpen={() => setOpenId(s.id)} onError={setError} /></li>)}
                  </ul>
                )}
                <button class="plain more" onClick={() => go('plan')}>Open the plan<Icon name="forward" size={16} /></button>
              </section>
            )}
            {!week && (
              <section>
                <h2>Training plan</h2>
                <p class="muted">An eight-week treadmill plan is ready when you are.</p>
                <button onClick={() => go('plan')}>Set up the plan</button>
              </section>
            )}

            {last && (
              <section aria-labelledby="last-h">
                <div class="label" id="last-h">Latest run · {dayLabel(last.day)}</div>
                <div class="stats">
                  <div><span class="num hero-num">{last.miles === undefined ? '—' : last.miles.toFixed(2)}</span>{last.miles !== undefined && <span class="unit">mi</span>}<span class="cap">Distance</span></div>
                  <div><span class="num big-num">{paceParts(last.pace).value}</span><span class="unit">{paceParts(last.pace).unit}</span><span class="cap">Pace</span></div>
                  <div><span class="num big-num">{duration(last.seconds)}</span><span class="cap">Time</span></div>
                </div>
                {lastZones && <ZoneBar rows={lastZones} thin />}
                <button class="plain more" onClick={() => go('runs')}>All runs<Icon name="forward" size={16} /></button>
              </section>
            )}
            {!last && (
              <section>
                <h2>Runs</h2>
                <p class="muted">Import a Health Auto Export or Apple Health file to see your runs here.</p>
                <button class="primary" onClick={() => go('runs')}>Import runs</button>
              </section>
            )}

            {goals.length > 0 && (
              <section aria-labelledby="goals-h">
                <h2 id="goals-h">Goals</h2>
                {goals.slice(0, 3).map(c => (
                  <div key={c.goal.id} class="mini goal-mini">
                    <Ring fraction={goalFraction(c.goal.status, c.progress)} label={`Progress toward ${c.goal.title}`} size={52} />
                    <div><span class="row-title">{c.goal.title}</span><span class="row-sub">{c.text}</span></div>
                  </div>
                ))}
                <button class="plain more" onClick={() => go('goals')}>All goals<Icon name="forward" size={16} /></button>
              </section>
            )}
            {sheet && <SessionSheet session={sheet} free={free} onClose={() => setOpenId(undefined)} />}
          </>
        )
      }}</Show>
      <p class="footnote">{relayUrl ? 'Syncing while the app is open.' : 'Not syncing: this device holds the only copy. Set a relay in Settings, or keep backups.'}</p>
    </Screen>
  )
}
