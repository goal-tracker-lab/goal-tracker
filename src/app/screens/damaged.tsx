import { useState } from 'preact/hooks'
import { ownerIdOf, parseMnemonic } from '../../evolu/secret.ts'
import type { createDeviceSettings } from '../device.ts'
import { describeError } from '../format.ts'

export function Damaged({ device, onReady }: { device: ReturnType<typeof createDeviceSettings>; onReady(): void }) {
  const [phrase, setPhrase] = useState('')
  const [error, setError] = useState('')
  const [otherOwner, setOtherOwner] = useState(false)
  return (
    <main class="page">
      <h1>This device lost its key</h1>
      <p>The stored key on this device is damaged, so your data cannot be opened. Your recovery phrase brings it back. Nothing has been deleted.</p>
      <label>
        Recovery phrase
        <textarea rows={5} autocapitalize="none" autocomplete="off" autocorrect="off" spellcheck={false} value={phrase}
          onInput={e => { setPhrase((e.currentTarget as HTMLTextAreaElement).value); setOtherOwner(false) }} />
      </label>
      {error && <p class="error" role="alert">{error}</p>}
      {otherOwner && (
        <p class="error" role="alert" data-testid="other-owner">
          This phrase opens different data from what is stored on this device. The stored data stays on the device but will not be shown while this phrase is used. Check the words, or continue only if you mean to switch.
        </p>
      )}
      <button class="primary" onClick={() => {
        try {
          const secret = parseMnemonic(phrase)
          const stored = device.ownerId()
          if (stored !== undefined && stored !== ownerIdOf(secret) && !otherOwner) { setError(''); setOtherOwner(true); return }
          device.saveSecret(secret, { replace: true })
          onReady()
        } catch (e) { setError(describeError(e)) }
      }}>{otherOwner ? 'Switch anyway' : 'Restore'}</button>
    </main>
  )
}
