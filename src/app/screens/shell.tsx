import { useState } from 'preact/hooks'
import { Goals } from './goals.tsx'
import { Home } from './home.tsx'
import { Plan } from './plan.tsx'
import { Runs } from './runs.tsx'
import { Settings } from './settings.tsx'

type Tab = 'home' | 'runs' | 'goals' | 'plan' | 'settings'
const tabs: { id: Tab; label: string }[] = [
  { id: 'home', label: 'Today' },
  { id: 'runs', label: 'Runs' },
  { id: 'goals', label: 'Goals' },
  { id: 'plan', label: 'Plan' },
  { id: 'settings', label: 'Settings' },
]

export function Shell() {
  const [tab, setTab] = useState<Tab>('home')
  return (
    <>
      <main data-screen={tab}>
        {tab === 'home' && <Home go={setTab} />}
        {tab === 'runs' && <Runs />}
        {tab === 'goals' && <Goals />}
        {tab === 'plan' && <Plan />}
        {tab === 'settings' && <Settings />}
      </main>
      <nav class="tabs" aria-label="Sections">
        {tabs.map(t => (
          <button key={t.id} aria-current={tab === t.id ? 'page' : undefined} onClick={() => setTab(t.id)}>{t.label}</button>
        ))}
      </nav>
    </>
  )
}
