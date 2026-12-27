import { useMemo, useState } from 'preact/hooks'
import { newOwnerSecret, mnemonicOf, parseMnemonic } from '../../evolu/secret.ts'
import { normalizeRelayUrl } from '../../evolu/config.ts'
import type { createDeviceSettings } from '../device.ts'
import { describeError } from '../format.ts'
import { needsHomeScreenHint, platformFacts } from '../platform.ts'
import { checkAnswers, pickWordPositions } from '../phrase-check.ts'

type Device = ReturnType<typeof createDeviceSettings>
interface Props { device: Device; onReady(): void }

export function Welcome({ device, onReady }: Props) {
  const [mode, setMode] = useState<'choose' | 'new' | 'add'>('choose')
  if (mode === 'new') return <StartNew device={device} onReady={onReady} onBack={() => setMode('choose')} />
  if (mode === 'add') return <AddDevice device={device} onReady={onReady} onBack={() => setMode('choose')} />
  return (
    <main class="center page">
      <h1>Goal Tracker</h1>
      <p>Track goals and training. Everything works offline and stays on your devices, encrypted if you sync.</p>
      {needsHomeScreenHint(platformFacts()) && (
        <p class="notice" data-testid="home-screen-hint">
          On iPhone and iPad, Safari and the Home Screen app keep separate data. Add this page to your Home Screen (Share, then Add to Home Screen) and set up from there.
        </p>
      )}
      <button class="primary" onClick={() => setMode('new')}>Start new</button>
      <button onClick={() => setMode('add')}>Add this device to my data</button>
    </main>
  )
}

function StartNew({ device, onReady, onBack }: Props & { onBack(): void }) {
  const secret = useMemo(() => newOwnerSecret(), [])
  const phrase = useMemo(() => mnemonicOf(secret), [secret])
  const positions = useMemo(() => pickWordPositions(24, Math.random), [])
  const [step, setStep] = useState<'show' | 'confirm'>('show')
  const [answers, setAnswers] = useState(['', '', ''])
  const [wrong, setWrong] = useState(false)
  const words = phrase.split(' ')
  const submit = () => {
    if (!checkAnswers(phrase, positions, answers)) { setWrong(true); return }
    try {
      device.saveSecret(secret)
    } catch {
      // Another tab already set this device up; carry on with what it saved.
      location.reload()
      return
    }
    onReady()
  }

  if (step === 'show') {
    return (
      <main class="page">
        <h1>Your recovery phrase</h1>
        <p>These 24 words are the only way to get your data onto a new phone or back after losing this one. Write them down and keep them somewhere safe. Anyone who has them can read and change your data; no one can reset them for you.</p>
        <ol class="phrase" data-testid="phrase">
          {words.map(w => <li>{w}</li>)}
        </ol>
        <button class="primary" onClick={() => setStep('confirm')}>I wrote them down</button>
        <button onClick={onBack}>Back</button>
      </main>
    )
  }
  return (
    <main class="page">
      <h1>Check your copy</h1>
      <p>Type the words you wrote down.</p>
      <form id="confirm-words" onSubmit={e => { e.preventDefault(); submit() }}>
      {positions.map((p, i) => (
        <label>
          Word {p}
          <input
            autocapitalize="none" autocomplete="off" autocorrect="off" spellcheck={false} value={answers[i]}
            onInput={e => { const value = (e.currentTarget as HTMLInputElement).value; setAnswers(previous => previous.map((a, j) => (j === i ? value : a))) }}
          />
        </label>
      ))}
      </form>
      {wrong && <p class="error" role="alert">Those do not match. Look at your copy again.</p>}
      <button class="primary" type="submit" form="confirm-words">Continue</button>
      <button onClick={() => { setStep('show'); setWrong(false) }}>Show the words again</button>
    </main>
  )
}

function AddDevice({ device, onReady, onBack }: Props & { onBack(): void }) {
  const [phrase, setPhrase] = useState('')
  const [relay, setRelay] = useState('')
  const [error, setError] = useState('')
  return (
    <main class="page">
      <h1>Add this device</h1>
      <p>Type the 24-word recovery phrase from your first device and the address of your sync relay. This device then downloads your data from it.</p>
      <label>
        Recovery phrase
        <textarea
          rows={5} autocapitalize="none" autocomplete="off" autocorrect="off" spellcheck={false} value={phrase}
          onInput={e => setPhrase((e.currentTarget as HTMLTextAreaElement).value)}
        />
      </label>
      <label>
        Relay address
        <input
          inputMode="url" autocapitalize="none" autocomplete="off" autocorrect="off" spellcheck={false}
          placeholder="wss://relay.example.com" value={relay}
          onInput={e => setRelay((e.currentTarget as HTMLInputElement).value)}
        />
      </label>
      {error && <p class="error" role="alert">{error}</p>}
      <button class="primary" onClick={() => {
        try {
          const secret = parseMnemonic(phrase)
          if (relay.trim()) normalizeRelayUrl(relay)
          device.saveSecret(secret)
          device.saveRelayUrl(relay)
          onReady()
        } catch (e) {
          setError(describeError(e))
        }
      }}>Add this device</button>
      <button onClick={onBack}>Back</button>
    </main>
  )
}
