import { useState } from 'preact/hooks'
import type { Goal } from '../../domain.ts'
import { Icon } from '../icons.tsx'
import { useApp, useData } from '../context.ts'
import { describeError, plural } from '../format.ts'
import { scaleSeries } from '../running/chart.ts'
import { dayLabel, goalFraction, metricCatalog, metricInfo, metricValue } from '../running/format.ts'
import { createGoalFrom, loadGoalCards, loadGoalSeries, loadSettings, type GoalCard } from '../running/model.ts'
import { navigate } from '../motion.ts'
import { ActionSheet, Sheet } from '../sheet.tsx'
import { useToast } from '../toast.tsx'
import { Ring, Screen, Show, today, useAction } from '../ui.tsx'

type View = { page: 'list' } | { page: 'goal'; id: string }

export function Goals() {
  const [view, setView] = useState<View>({ page: 'list' })
  const [adding, setAdding] = useState(false)
  const to = (move: 'push' | 'pop', next: View) => void navigate(move, () => setView(next))
  if (view.page === 'goal') return <GoalDetail id={view.id} onBack={() => to('pop', { page: 'list' })} />
  return (
    <>
      <GoalList open={id => to('push', { page: 'goal', id })} add={() => setAdding(true)} />
      {adding && <NewGoal onClose={() => setAdding(false)} />}
    </>
  )
}

function GoalList({ open, add }: { open(id: string): void; add(): void }) {
  const cards = useData(async ({ domain }) => loadGoalCards(domain, await loadSettings(domain, today())))
  return (
    <Screen title="Goals" actions={<button class="primary small" onClick={add}>New goal</button>}>
      <Show data={cards}>{list => {
        const active = list.filter(c => c.goal.status === 'active')
        const finished = list.filter(c => c.goal.status !== 'active')
        return (
          <>
            {list.length === 0 && <p class="muted">No goals yet. A goal tracks one measure from your runs, like distance or resting heart rate, toward a target.</p>}
            <ul class="list">{active.map(c => <li key={c.goal.id}><GoalRow card={c} onOpen={() => open(c.goal.id)} /></li>)}</ul>
            {finished.length > 0 && (
              <>
                <h2 class="group-title">Finished or dropped</h2>
                <ul class="list">{finished.map(c => <li key={c.goal.id}><GoalRow card={c} onOpen={() => open(c.goal.id)} /></li>)}</ul>
              </>
            )}
          </>
        )
      }}</Show>
    </Screen>
  )
}

const fractionOf = (card: GoalCard) => goalFraction(card.goal.status, card.progress)

function GoalRow({ card, onOpen }: { card: GoalCard; onOpen(): void }) {
  return (
    <button class="row with-ring" onClick={onOpen}>
      <Ring fraction={fractionOf(card)} label={`Progress toward ${card.goal.title}`} size={52}>{fractionOf(card) >= 1 ? '✓' : ''}</Ring>
      <span class="row-text">
        <span class="row-title">{card.goal.title}</span>
        <span class="row-sub">{card.text}</span>
      </span>
      <Icon name="forward" size={18} />
    </button>
  )
}

function NewGoal({ onClose }: { onClose(): void }) {
  const { tracker } = useApp()
  const toast = useToast()
  const [metric, setMetric] = useState(metricCatalog[0]!.key)
  const { saving, error, run } = useAction()
  const info = metricInfo(metric)
  return (
    <Sheet title="New goal" onClose={onClose}>{({ close }) => (
      <form onSubmit={async e => {
        e.preventDefault()
        const f = new FormData(e.currentTarget as HTMLFormElement)
        const raw = String(f.get('target')).trim()
        void run(async () => {
          await createGoalFrom(tracker.domain, {
            title: String(f.get('title')), metricKey: metric, target: raw === '' ? null : Number(raw), startDay: String(f.get('start')),
          })
          toast('Goal created')
          close()
        })
      }}>
        <label>Name<input name="title" placeholder="Run 5 miles" required /></label>
        <fieldset class="choices compact">
          <legend>What it measures</legend>
          {metricCatalog.map(m => (
            <label key={m.key} class="choice">
              <input type="radio" name="metric" value={m.key} checked={m.key === metric} onChange={() => setMetric(m.key)} />
              <span>{m.label}</span>
            </label>
          ))}
        </fieldset>
        <label>Target{info.unit ? ` (${info.unit})` : ''}<input name="target" inputMode="decimal" placeholder="optional" /></label>
        <p class="muted">{info.better === 'increase' ? 'Higher is better.' : 'Lower is better.'}{metric === 'run.pace' ? ' Enter pace in minutes per mile, like 9.5 for 9:30.' : ''}</p>
        <label>Counting from<input name="start" type="date" required defaultValue={today()} /></label>
        {error && <p class="error" role="alert">{error}</p>}
        <button class="primary" type="submit" disabled={saving}>Create goal</button>
      </form>
    )}</Sheet>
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
    <Show data={data} fallback={<Screen title="" back={{ label: 'Goals', onClick: onBack }} />}>{value => value
      ? <GoalBody card={value.card} series={value.series} onBack={onBack} />
      : <Screen title="Goal" back={{ label: 'Goals', onClick: onBack }}><p>This goal no longer exists.</p></Screen>}</Show>
  )
}

function GoalBody({ card, series, onBack }: { card: GoalCard; series: { day: string; value: number }[]; onBack(): void }) {
  const { tracker } = useApp()
  const goal: Goal = card.goal
  const [confirm, setConfirm] = useState(false)
  const toast = useToast()
  const info = metricInfo(goal.metricKey)
  const chart = scaleSeries(series.map((p, i) => ({ x: i, y: p.value })), { width: 320, height: 120, pad: 8 }, { invert: info.better === 'decrease' })
  const { saving, error, run } = useAction()
  const set = (status: Goal['status'], done?: string) => run(async () => { await tracker.domain.goals.update(goal.id, { status }); if (done) toast(done) })
  return (
    <Screen title={goal.title} eyebrow={info.label} back={{ label: 'Goals', onClick: onBack }}>
      <section class="goal-hero">
        <Ring fraction={fractionOf(card)} label="Progress" size={96}>{fractionOf(card) >= 1 ? '✓' : `${Math.round(fractionOf(card) * 100)}%`}</Ring>
        <div>
          <p data-testid="goal-text" class="goal-text">{card.text}</p>
          <p class="muted">{goal.target !== null ? `Target ${metricValue(goal.metricKey, goal.target)} · ` : ''}from {dayLabel(goal.startDay)}</p>
        </div>
      </section>
      {chart.points.length > 0 && (
        <section aria-label="Values over time">
          <svg viewBox="0 0 320 120" class="chart" role="img" aria-label={`${plural(series.length, 'run')}, latest ${metricValue(goal.metricKey, series.at(-1)!.value)}`}>
            <path d={chart.d} fill="none" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />
            {chart.points.map(([x, y]) => <circle cx={x} cy={y} r="3.5" fill="currentColor" />)}
          </svg>
          <p class="muted">One dot per run, {dayLabel(series[0]!.day)} to {dayLabel(series.at(-1)!.day)}. Up is better.</p>
        </section>
      )}
      {error && <p class="error" role="alert">{error}</p>}
      {goal.status === 'active'
        ? <><button class="primary" onClick={() => set('done', 'Goal finished')}>Mark as done</button><button onClick={() => set('dropped')}>Drop this goal</button></>
        : <button onClick={() => set('active')}>Reopen</button>}
      <button class="danger" onClick={() => setConfirm(true)}>Delete goal…</button>
      {confirm && (
        <ActionSheet title="Delete this goal?" message="Your runs are not affected." onClose={() => setConfirm(false)}
          actions={[{ label: 'Delete goal', destructive: true, run: () => run(async () => { await tracker.domain.goals.remove(goal.id); onBack() }) }]} />
      )}
    </Screen>
  )
}
