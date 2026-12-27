import { useEffect, useState } from 'preact/hooks'
import { useData } from '../context.ts'
import { Icon, type IconName } from '../icons.tsx'
import { navigate, scrollTop } from '../motion.ts'
import { loadPhase } from '../running/model.ts'
import { ImporterProvider } from '../importer.tsx'
import { ToastHost } from '../toast.tsx'
import { today } from '../ui.tsx'
import { Goals } from './goals.tsx'
import { Home } from './home.tsx'
import { Plan } from './plan.tsx'
import { Runs } from './runs.tsx'
import { Settings } from './settings.tsx'

export type Tab = 'home' | 'runs' | 'goals' | 'plan' | 'settings'
const tabs: { id: Tab; label: string; icon: IconName }[] = [
  { id: 'home', label: 'Today', icon: 'today' },
  { id: 'runs', label: 'Runs', icon: 'runs' },
  { id: 'goals', label: 'Goals', icon: 'goals' },
  { id: 'plan', label: 'Plan', icon: 'plan' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
]
const order = (tab: Tab) => tabs.findIndex(t => t.id === tab)

export function Shell() {
  const [tab, setTab] = useState<Tab>('home')
  const phase = useData(({ domain }) => loadPhase(domain, today()))
  // The light behind the app takes its colour from the training phase.
  useEffect(() => {
    const root = document.documentElement
    if (phase.state === 'ready' && phase.value) root.dataset.phase = phase.value
    else delete root.dataset.phase
  }, [phase])

  // Tapping the tab you are on scrolls to the top first and, once there, returns to that tab's first page (as on iOS).
  const [resets, setResets] = useState<Record<Tab, number>>({ home: 0, runs: 0, goals: 0, plan: 0, settings: 0 })
  const go = (next: Tab) => {
    if (next === tab) {
      if (window.scrollY > 24) scrollTop()
      // Only the tabs that open deeper pages have a first page to return to; the others would lose what was typed for nothing.
      else if (tab === 'runs' || tab === 'goals') void navigate('pop', () => setResets(r => ({ ...r, [tab]: r[tab] + 1 })))
      return
    }
    void navigate(order(next) > order(tab) ? 'tab-forward' : 'tab-back', () => { setTab(next); scrollTop() })
  }
  return (
    <ToastHost><ImporterProvider>
      <main data-screen={tab}>
        {tab === 'home' && <Home key={resets.home} go={go} />}
        {tab === 'runs' && <Runs key={resets.runs} />}
        {tab === 'goals' && <Goals key={resets.goals} />}
        {tab === 'plan' && <Plan key={resets.plan} />}
        {tab === 'settings' && <Settings key={resets.settings} />}
      </main>
      <nav class="tabs" aria-label="Sections" style={{ '--i': order(tab) }}>
        <span class="pill" aria-hidden="true" />
        {tabs.map(t => (
          <button key={t.id} aria-current={tab === t.id ? 'page' : undefined} onClick={() => go(t.id)}><Icon name={t.icon} />{t.label}</button>
        ))}
      </nav>
    </ImporterProvider></ToastHost>
  )
}
