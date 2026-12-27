import { createAppOwner, createOwnerSecret, createRandomBytes, MnemonicFromString, mnemonicToOwnerSecret, ownerSecretToMnemonic, type OwnerSecret } from '@evolu/common'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'

/** A new random owner secret: the one thing that identifies the user's data and encrypts it. */
export const newOwnerSecret = (): OwnerSecret => createOwnerSecret({ randomBytes: createRandomBytes() })

/** The recovery phrase (twenty-four words) the user writes down; it is the secret in words. */
export const mnemonicOf = (secret: OwnerSecret): string => ownerSecretToMnemonic(secret)

/**
 * Reads a recovery phrase as people type it: any case, any spacing or line breaks. Throws a message that
 * tells the user what to check rather than a type error.
 */
export function parseMnemonic(input: string): OwnerSecret {
  const words = input.trim() ? input.trim().split(/\s+/).length : 0
  if (words === 0) throw new Error('Enter the recovery phrase.')
  const parsed = MnemonicFromString.fromUnknown(input)
  if (!parsed.ok) {
    throw new Error(words !== 24
      ? `That recovery phrase has ${words} words; it should have 24. Check that none are missing.`
      : 'That recovery phrase is not valid. Check each word for typos.')
  }
  // A valid shorter phrase (12 words) parses but is a 16-byte secret, which would silently open a different owner.
  if (words !== 24) throw new Error(`That recovery phrase has ${words} words; it should have 24.`)
  return mnemonicToOwnerSecret(parsed.value)
}

/**
 * The secret behind deterministic row ids, derived from the owner secret so that restoring the phrase on a
 * new device restores the ids too (an import there then finds the same rows instead of duplicating them).
 */
export const idSecretFrom = (ownerSecret: Uint8Array): Uint8Array =>
  hmac(sha256, ownerSecret, new TextEncoder().encode('goal-tracker/id-secret/v1'))

/** The public id of the owner a secret opens. Safe to store and compare; it does not reveal the secret. */
export const ownerIdOf = (secret: OwnerSecret): string => createAppOwner(secret).id as string
