import { useState } from 'preact/hooks'
import { importSnapshot, parseSnapshot, type Snapshot } from '../../backup/snapshot.ts'
import { useApp, useData } from '../context.ts'
import { zoneBounds } from '../../running/metrics.ts'
import { loadSettings, saveSettings } from '../running/model.ts'
import { Sheet } from '../sheet.tsx'
import { useToast } from '../toast.tsx'
import { Screen, Show, today } from '../ui.tsx'
import { backupFileName, describeError, localDay } from '../format.ts'

export function Settings() {
  return (
    <Screen title="Settings">
      <RunningSettings />
      <Backup />
      <Sync />
      <Recovery />
      <DeleteData />
    </Screen>
  )
}

function Sync() {
  const { tracker, device, relayUrl } = useApp()
  const [address, setAddress] = useState(relayUrl ?? '')
  const [message, setMessage] = useState('')
  const [copied, setCopied] = useState(false)
  return (
    <section aria-labelledby="sync-h">
      <h2 id="sync-h">Sync</h2>
      <p class="muted">Devices stay in step through a relay you run. The relay only sees encrypted data. Sync happens while the app is open.</p>
      <label>
        Relay address
        <input
          inputMode="url" autocapitalize="none" autocomplete="off" autocorrect="off" spellcheck={false}
          placeholder="wss://relay.example.com" value={address}
          onInput={e => { setAddress((e.currentTarget as HTMLInputElement).value); setMessage('') }}
        />
      </label>
      <button onClick={() => {
        try {
          device.saveRelayUrl(address)
          location.reload() // the connection is made when the app opens
        } catch (e) {
          setMessage(describeError(e))
        }
      }}>{address.trim() ? 'Save and reconnect' : relayUrl ? 'Turn sync off' : 'Save'}</button>
      {message && <p class="error" role="alert">{message}</p>}
      <p class="muted">Your owner id, for the relay's guest list:</p>
      <p><code class="owner" data-testid="owner-id">{tracker.ownerId}</code></p>
      <button onClick={async () => {
        try { await navigator.clipboard.writeText(tracker.ownerId); setCopied(true) } catch { setCopied(false) }
      }}>{copied ? 'Copied' : 'Copy owner id'}</button>
    </section>
  )
}

function Recovery() {
  const { tracker } = useApp()
  const [shown, setShown] = useState(false)
  return (
    <section aria-labelledby="recovery-h">
      <h2 id="recovery-h">Recovery phrase</h2>
      <p class="muted">Needed to add a device or to recover after losing this one. Anyone with it can read and change your data.</p>
      {shown
        ? <ol class="phrase" data-testid="phrase">{tracker.recoveryPhrase().split(' ').map(w => <li>{w}</li>)}</ol>
        : null}
      <button onClick={() => setShown(!shown)}>{shown ? 'Hide' : 'Show recovery phrase'}</button>
    </section>
  )
}

function Backup() {
  const { tracker } = useApp()
  const [message, setMessage] = useState('')
  // A backup made from other data waits here for the user's say-so.
  const [pending, setPending] = useState<Snapshot | undefined>()
  const restore = async (snapshot: Snapshot) => {
    const result = await tracker.store.batch(() => importSnapshot(tracker.store, snapshot))
    setMessage(`Restored ${result.written} items; ${result.skipped} were already here.`)
  }
  return (
    <section aria-labelledby="backup-h">
      <h2 id="backup-h">Backup</h2>
      <p class="muted">A file with all your data that does not depend on any server. It is not encrypted: keep it private. Restoring counts as an edit made now, so restore on a device that has already synced, or on a new device before adding your others; otherwise older values in the file can override newer edits made elsewhere.</p>
      <button onClick={async () => {
        try {
          const text = await tracker.backup()
          const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
          const link = Object.assign(document.createElement('a'), { href: url, download: backupFileName(localDay(new Date())) })
          document.body.append(link)
          link.click()
          link.remove()
          setTimeout(() => URL.revokeObjectURL(url), 10_000)
          setMessage('Backup saved.')
        } catch (e) {
          setMessage(describeError(e))
        }
      }}>Download backup</button>
      <label class="filebutton secondary">
        Restore from a backup file
        <input type="file" class="sr-only" accept="application/json,.json" onChange={async e => {
          const input = e.currentTarget as HTMLInputElement
          const file = input.files?.[0]
          input.value = ''
          if (!file) return
          try {
            const snapshot = parseSnapshot(await file.text())
            if (snapshot.ownerId !== undefined && snapshot.ownerId !== tracker.ownerId) { setPending(snapshot); setMessage(''); return }
            await restore(snapshot)
          } catch (error) {
            setMessage(describeError(error))
          }
        }} />
      </label>
      {pending && (
        <div role="alert" data-testid="backup-other-owner">
          <p class="error">This backup was made from different data than what is on this device. Restoring adds its items next to this device's data, and runs you import later from a health file may then show up twice.</p>
          <button onClick={() => { const snapshot = pending; setPending(undefined); void restore(snapshot).catch(error => setMessage(describeError(error))) }}>Restore anyway</button>
          <button onClick={() => setPending(undefined)}>Cancel</button>
        </div>
      )}
      {message && <p role="status" data-testid="backup-message">{message}</p>}
    </section>
  )
}

function DeleteData() {
  const { tracker, relayUrl } = useApp()
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const [error, setError] = useState('')
  const [deleting, setDeleting] = useState(false)
  return (
    <section aria-labelledby="delete-h">
      <h2 id="delete-h">Delete data on this device</h2>
      <p class="muted">Removes everything stored here and signs this device out.</p>
      <button class="danger" onClick={() => setOpen(true)}>Delete data on this device…</button>
      {open && (
        <Sheet title="Delete data?" onClose={() => { setOpen(false); setTyped(''); setError(''); setDeleting(false) }}>{({ close }) => (
          <>
            <p>This removes everything stored here and signs this device out.
              {relayUrl ? ' Changes that have not synced yet are lost; other devices and the relay keep their copies.'
                : ' You are not syncing, so this device holds the only copy: download a backup first.'}
            </p>
            <label>
              Type delete to confirm
              <input autocapitalize="none" autocomplete="off" autocorrect="off" spellcheck={false} value={typed}
                onInput={e => setTyped((e.currentTarget as HTMLInputElement).value)} />
            </label>
            {error && <p class="error" role="alert">{error}</p>}
            <button class="danger" disabled={deleting || typed.trim().toLowerCase() !== 'delete'} onClick={async () => {
              setDeleting(true)
              try { await tracker.deleteLocalData() } catch (e) { setError(describeError(e)); setDeleting(false) }
            }}>Delete everything on this device</button>
            <button onClick={close}>Cancel</button>
          </>
        )}</Sheet>
      )}
    </section>
  )
}

function RunningSettings() {
  const { tracker } = useApp()
  const settings = useData(({ domain }) => loadSettings(domain, today()))
  const toast = useToast()
  const [message, setMessage] = useState('')
  return (
    <section aria-labelledby="running-h">
      <h2 id="running-h">Running</h2>
      <Show data={settings}>{value => (
        <form onSubmit={async e => {
          e.preventDefault()
          const f = new FormData(e.currentTarget as HTMLFormElement)
          try {
            const cutoffs = ['z2', 'z3', 'z4', 'z5'].map(name => String(f.get(name)).trim())
            const given = cutoffs.filter(Boolean).length
            if (given !== 0 && given !== 4) throw new Error('Fill in all four zone cut-offs, or leave all four empty for automatic zones.')
            await saveSettings(tracker.domain, {
              maxHr: Number(f.get('maxHr')), restingHr: Number(f.get('restingHr')), planStart: String(f.get('planStart')),
              // Empty goes back to automatic; nothing is written when it was automatic already.
              ...(given === 4 ? { manual: cutoffs.map(Number) as [number, number, number, number] } : value.manual ? { manual: null } : {}),
            })
            setMessage(''); toast('Saved')
          } catch (err) { setMessage(describeError(err)) }
        }}>
          <p class="muted">Heart-rate zones are worked out from these. A run keeps the zones it was first imported with.</p>
          <div class="two">
            <label>Max heart rate<input name="maxHr" inputMode="numeric" defaultValue={value.maxHr} /></label>
            <label>Resting heart rate<input name="restingHr" inputMode="numeric" defaultValue={value.restingHr} /></label>
          </div>
          <label>Default plan start<input name="planStart" type="date" defaultValue={value.planStart} /></label>
          <p class="muted">Your own zone cut-offs (optional). Each is the heart rate where that zone starts; leave all four empty to use the zones worked out above, shown here in grey. They apply to runs you import from now on.</p>
          {(() => {
            const automatic = zoneBounds(value.maxHr, value.restingHr)
            return (
              <div class="two">
                {['z2', 'z3', 'z4', 'z5'].map((name, i) => (
                  <label key={name}>Zone {i + 2} starts at (bpm)<input name={name} inputMode="numeric" placeholder={String(automatic[i])} defaultValue={value.manual?.[i] ?? ''} /></label>
                ))}
              </div>
            )
          })()}
          {message && <p class="error" role="alert">{message}</p>}
          <button class="primary" type="submit">Save running settings</button>
        </form>
      )}</Show>
    </section>
  )
}
