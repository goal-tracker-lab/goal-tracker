import { describe, expect, it } from 'vitest'
import { createOwnerSecret, createRandomBytes, ownerSecretToMnemonic } from '@evolu/common'
import { ownerIdOf, idSecretFrom, newOwnerSecret, parseMnemonic, mnemonicOf } from '../src/evolu/secret.ts'

describe('owner secret and recovery phrase', () => {
  it('creates a secret whose phrase restores the same secret', () => {
    const secret = newOwnerSecret()
    expect(parseMnemonic(mnemonicOf(secret))).toEqual(secret)
  })
  it('reads a phrase typed with different case, extra spaces and line breaks', () => {
    const secret = createOwnerSecret({ randomBytes: createRandomBytes() })
    const phrase = ownerSecretToMnemonic(secret)
    const messy = '  ' + phrase.toUpperCase().split(' ').join('  \n ') + ' \n'
    expect(parseMnemonic(messy)).toEqual(secret)
  })
  it('is twenty-four words long', () => {
    expect(mnemonicOf(newOwnerSecret()).split(' ')).toHaveLength(24)
  })
  it('asks for a phrase when none was typed', () => {
    expect(() => parseMnemonic('')).toThrow('Enter the recovery phrase.')
    expect(() => parseMnemonic(' \n ')).toThrow('Enter the recovery phrase.')
  })
  it('says how many words it should have when some are missing or extra', () => {
    const words = mnemonicOf(newOwnerSecret()).split(' ')
    expect(() => parseMnemonic(words.slice(0, 12).join(' '))).toThrow('has 12 words; it should have 24')
    expect(() => parseMnemonic(words.slice(0, 23).join(' '))).toThrow('has 23 words; it should have 24')
    expect(() => parseMnemonic([...words, 'abandon'].join(' '))).toThrow('has 25 words; it should have 24')
  })
  it('does not open a different owner from a valid twelve-word phrase', () => {
    const twelve = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
    expect(() => parseMnemonic(twelve)).toThrow('it should have 24')
  })
  it('points at typos when the count is right but a word is wrong', () => {
    const words = mnemonicOf(newOwnerSecret()).split(' ')
    expect(() => parseMnemonic([...words.slice(0, 23), 'zzzzzz'].join(' '))).toThrow('not valid. Check each word for typos')
  })
})

describe('id secret', () => {
  it('is derived from the owner secret, so one phrase restores the ids too', () => {
    const secret = newOwnerSecret()
    expect(idSecretFrom(secret)).toEqual(idSecretFrom(secret))
    expect(idSecretFrom(secret).length).toBe(32)
  })
  it('never changes for a given secret (a change would give every row a new id and duplicate every import)', () => {
    const hex = Array.from(idSecretFrom(new Uint8Array(32).fill(7)), b => b.toString(16).padStart(2, '0')).join('')
    expect(hex).toBe('a4caf133ad3fce0063b0e36ea6a1af878007f10419de5b376e909a537507dde1')
  })
  it('differs between owners and from the owner secret itself', () => {
    const a = newOwnerSecret()
    const b = newOwnerSecret()
    expect(idSecretFrom(a)).not.toEqual(idSecretFrom(b))
    expect(idSecretFrom(a)).not.toEqual(a)
  })

  it('names the owner a secret opens, the same way every time and differently for another secret', () => {
    const secret = newOwnerSecret()
    expect(ownerIdOf(secret)).toBe(ownerIdOf(secret))
    expect(ownerIdOf(secret)).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(ownerIdOf(newOwnerSecret())).not.toBe(ownerIdOf(secret))
  })
})
