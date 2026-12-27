import { useState } from 'preact/hooks'
import type { Goal } from '../../domain.ts'
import { useApp, useData } from '../context.ts'
import { describeError, plural } from '../format.ts'
import { scaleSeries } from '../running/chart.ts'
import { dayLabel, metricCatalog, metricInfo, metricValue } from '../running/format.ts'
import { createGoalFrom, loadGoalCards, loadGoalSeries, loadSettings, type GoalCard } from '../running/model.ts'
import { Back, ProgressBar, Show, today, useAction } from '../ui.tsx'

type View = { page: 'list' } | { page: 'new' } | { page: 'goal'; id: string }

export function Goals() {
  const [view, setView] = useState<View>({ page: 'list' })
  if (view.page === 'new') return <NewGoal onDone={() => setView({ page: 'list' })} />
  if (view.page === 'goal') return <GoalDetail id={view.id} onBack={() => setView({ page: 'list' })} />
  return <GoalList open={id => setView({ page: 'goal', id })} add={() => setView({ page: 'new' })} />
}

function GoalList({ open, add }: { open(id: string): void; add(): void }) {
  const cards = useData(async ({ domain }) => loadGoalCards(domain, await loadSettings(domain, today())))
  return (
    <>
      <h1>Goals</h1>
      <button class="primary" onClick={add}>New goal</button>
      <Show data={cards}>{list => {
        const active = list.filter(c => c.goal.status === 'active')
        const finished = list.filter(c => c.goal.status !== 'active')
        return (
          <>
            {list.length === 0 && <p class="muted">No goals yet. A goal tracks one measure from your runs, like distance or resting heart rate, toward a target.</p>}
            <ul class="list">{active.map(c => <li key={c.goal.id}><GoalRow card={c} onOpen={() => open(c.goal.id)} /></li>)}</ul>
            {finished.length > 0 && (
              <>
                <h2>Finished or dropped</h2>
                <ul class="list">{finished.map(c => <li key={c.goal.id}><GoalRow card={c} onOpen={() => open(c.goal.id)} /></li>)}</ul>
              </>
            )}
          </>
        )
      }}</Show>
    </>
  )
}

function GoalRow({ card, onOpen }: { card: GoalCard; onOpen(): void }) {
  const fraction = card.progress.state === 'in-progress' ? card.progress.fraction : undefined
  return (
    <button class="row" onClick={onOpen}>
      <span class="row-title">{card.goal.title}</span>
      <span class="row-sub">{card.text}</span>
      {fraction !== undefined && <ProgressBar fraction={fraction} label={`Progress toward ${card.goal.title}`} />}
    </button>
  )
}

function NewGoal({ onDone }: { onDone(): void }) {
  const { tracker } = useApp()
  const [metric, setMetric] = useState(metricCatalog[0]!.key)
  const { saving, error, run } = useAction()
  const info = metricInfo(metric)
  return (
    <>
      <Back onClick={onDone}>Goals</Back>
      <h1>New goal</h1>
      <form class="card" onSubmit={async e => {
        e.preventDefault()
        const f = new FormData(e.currentTarget as HTMLFormElement)
        const raw = String(f.get('target')).trim()
        void run(async () => {
          await createGoalFrom(tracker.domain, {
            title: String(f.get('title')), metricKey: metric, target: raw === '' ? null : Number(raw), startDay: String(f.get('start')),
          })
          onDone()
        })
      }}>
        <label>Name<input name="title" placeholder="Run 5 miles" required /></label>
        <label>What it measures
          <select value={metric} onChange={e => setMetric((e.currentTarget as HTMLSelectElement).value)}>
            {metricCatalog.map(m => <option value={m.key}>{m.label}</option>)}
          </select>
        </label>
        <label>Target{info.unit ? ` (${info.unit})` : ''}<input name="target" inputMode="decimal" placeholder="optional" /></label>
        <p class="muted">{info.better === 'increase' ? 'Higher is better.' : 'Lower is better.'}{metric === 'run.pace' ? ' Enter pace in minutes per mile, like 9.5 for 9:30.' : ''}</p>
        <label>Counting from<input name="start" type="date" required defaultValue={today()} /></label>
        {error && <p class="error" role="alert">{error}</p>}
        <button class="primary" type="submit" disabled={saving}>Create goal</button>
      </form>
    </>
  )
}

function GoalDetail({ id, onBack }: { id: string; onBack(): void }) {
  const data = useData(async ({ domain }) => {
    const settings = await loadSettings(domain, today())
    const goal = await domain.goals.get(id)
    if (!goal) return undefined
    const card = (await loadGoalCards(domain, settings)).find(c => c.goal.id === id)
    return card && { card, series: await loadGoalSeries(domain, goal, settings) }
  }, [id])
  return (
    <>
      <Back onClick={onBack}>Goals</Back>
      <Show data={data}>{value => value ? <GoalBody card={value.card} series={value.series} onBack={onBack} /> : <p>This goal no longer exists.</p>}</Show>
    </>
  )
}

function GoalBody({ card, series, onBack }: { card: GoalCard; series: { day: string; value: number }[]; onBack(): void }) {
  const { tracker } = useApp()
  const goal: Goal = card.goal
  const [confirm, setConfirm] = useState(false)
  const info = metricInfo(goal.metricKey)
  const chart = scaleSeries(series.map((p, i) => ({ x: i, y: p.value })), { width: 320, height: 120, pad: 8 }, { invert: info.better === 'decrease' })
  const { saving, error, run } = useAction()
  const set = (status: Goal['status']) => run(() => tracker.domain.goals.update(goal.id, { status }).then(() => undefined))
  return (
    <>
      <h1>{goal.title}</h1>
      <p>{info.label}{goal.target !== null ? ` · target ${metricValue(goal.metricKey, goal.target)}` : ''} · from {dayLabel(goal.startDay)}</p>
      <p data-testid="goal-text">{card.text}</p>
      {card.progress.state === 'in-progress' && card.progress.fraction !== undefined && <ProgressBar fraction={card.progress.fraction} label="Progress" />}
      {chart.points.length > 0 && (
        <section aria-label="Values over time">
          <svg viewBox="0 0 320 120" class="chart" role="img" aria-label={`${plural(series.length, 'run')}, latest ${metricValue(goal.metricKey, series.at(-1)!.value)}`}>
            <path d={chart.d} fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
            {chart.points.map(([x, y]) => <circle cx={x} cy={y} r="3" fill="currentColor" />)}
          </svg>
          <p class="muted">One dot per run, {dayLabel(series[0]!.day)} to {dayLabel(series.at(-1)!.day)}. Up is better.</p>
        </section>
      )}
      {error && <p class="error" role="alert">{error}</p>}
      {goal.status === 'active'
        ? <><button onClick={() => set('done')}>Mark as done</button><button onClick={() => set('dropped')}>Drop this goal</button></>
        : <button onClick={() => set('active')}>Reopen</button>}
      {!confirm
        ? <button class="danger" onClick={() => setConfirm(true)}>Delete goal…</button>
        : (
          <section class="card">
            <p>Delete this goal? Your runs are not affected.</p>
            <button class="danger" disabled={saving} onClick={() => void run(async () => { await tracker.domain.goals.remove(goal.id); onBack() })}>Delete goal</button>
            <button onClick={() => setConfirm(false)}>Cancel</button>
          </section>
        )}
    </>
  )
}
