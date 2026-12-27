import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'

const text = new TextEncoder()

const base64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')

/** Kind tag plus each part behind a 4-byte length, so field boundaries cannot collide. */
function frame(kind: string, parts: readonly string[]): Uint8Array {
  const chunks = [kind, ...parts].map(part => text.encode(part))
  const out = new Uint8Array(chunks.reduce((sum, c) => sum + 4 + c.length, 0))
  const view = new DataView(out.buffer)
  let at = 0
  for (const chunk of chunks) {
    view.setUint32(at, chunk.length)
    out.set(chunk, at + 4)
    at += 4 + chunk.length
  }
  return out
}

/**
 * Deterministic, keyed row ids. Two devices holding the same secret derive the same id for the
 * same source record (idempotent imports), and the stored id does not reveal the source key.
 */
export function createIdFactory(secret: Uint8Array) {
  if (secret.length < 32) throw new Error('The id secret must be at least 32 bytes.')
  const derive = (kind: string, ...parts: string[]) =>
    base64url(hmac(sha256, secret, frame(kind, parts)).slice(0, 16))
  return {
    observation: (domain: string, sourceKey: string) => derive('observation', domain, sourceKey),
    annotation: (observationId: string, key: string) => derive('annotation', observationId, key),
    link: (slotId: string, observationId: string) => derive('link', slotId, observationId),
    chunk: (observationId: string, seq: number) => derive('chunk', observationId, String(seq)),
    plan: (goalId: string, key: string) => derive('plan', goalId, key),
    slot: (planId: string, key: string) => derive('slot', planId, key),
    meta: (key: string) => derive('meta', key),
  }
}

export type IdFactory = ReturnType<typeof createIdFactory>
