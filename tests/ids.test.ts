import { describe, expect, it } from 'vitest'
import { createIdFactory } from '../src/ids.ts'

const secretA = new Uint8Array(32).fill(1)
const secretB = new Uint8Array(32).fill(2)

describe('id factory', () => {
  it('derives the same observation id from the same source key', () => {
    const ids = createIdFactory(secretA)
    expect(ids.observation('running', 'apple:1:2:Watch')).toBe(ids.observation('running', 'apple:1:2:Watch'))
  })

  it('derives different ids for a different domain or source key', () => {
    const ids = createIdFactory(secretA)
    const base = ids.observation('running', 'k')
    expect(ids.observation('cycling', 'k')).not.toBe(base)
    expect(ids.observation('running', 'k2')).not.toBe(base)
  })

  it('is keyed: another secret gives another id for the same input', () => {
    expect(createIdFactory(secretB).observation('running', 'k')).not.toBe(createIdFactory(secretA).observation('running', 'k'))
  })

  it('produces 22-character base64url ids (16 bytes), the shape Evolu accepts', () => {
    const id = createIdFactory(secretA).observation('running', 'k')
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/)
  })

  it('does not let field boundaries collide', () => {
    const ids = createIdFactory(secretA)
    expect(ids.observation('a', 'bc')).not.toBe(ids.observation('ab', 'c'))
    expect(ids.annotation('x', 'yz')).not.toBe(ids.annotation('xy', 'z'))
  })

  it('keeps different id kinds apart even for equal inputs', () => {
    const ids = createIdFactory(secretA)
    expect(ids.annotation('p', 'q')).not.toBe(ids.link('p', 'q'))
    expect(ids.link('p', 'q')).not.toBe(ids.chunk('p', 0))
  })

  it('derives the link id from the slot and observation so two devices agree', () => {
    const ids = createIdFactory(secretA)
    expect(ids.link('slot1', 'obs1')).toBe(createIdFactory(secretA).link('slot1', 'obs1'))
    expect(ids.link('slot1', 'obs1')).not.toBe(ids.link('obs1', 'slot1'))
  })

  it('rejects a secret that is too short', () => {
    expect(() => createIdFactory(new Uint8Array(8))).toThrow(/32 bytes/)
  })
})

describe('meta ids', () => {
  it('derives a stable valid id per meta key, distinct from other kinds', () => {
    const ids = createIdFactory(secretA)
    expect(ids.meta('schemaVersion')).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(ids.meta('schemaVersion')).toBe(createIdFactory(secretA).meta('schemaVersion'))
    expect(ids.meta('schemaVersion')).not.toBe(ids.meta('minReader'))
    expect(ids.meta('x')).not.toBe(ids.annotation('x', ''))
  })
})

describe('id factory: plans and slots', () => {
  it('derives plan and slot ids from keys so two devices agree', () => {
    const a = createIdFactory(secretA)
    const b = createIdFactory(secretA)
    expect(a.plan('goal1', 'eight-week')).toBe(b.plan('goal1', 'eight-week'))
    expect(a.slot(a.plan('goal1', 'eight-week'), 'w1_r1')).toBe(b.slot(b.plan('goal1', 'eight-week'), 'w1_r1'))
  })
  it('keeps plan, slot and other kinds apart', () => {
    const ids = createIdFactory(secretA)
    expect(ids.plan('p', 'q')).not.toBe(ids.link('p', 'q'))
    expect(ids.slot('p', 'q')).not.toBe(ids.plan('p', 'q'))
    expect(ids.plan('p', 'q')).not.toBe(ids.plan('p', 'r'))
  })
})
