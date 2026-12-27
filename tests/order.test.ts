import { describe, expect, it } from 'vitest'
import { compareByPosition, positionBetween } from '../src/order.ts'

describe('slot ordering', () => {
  it('creates a first position in an empty list', () => {
    expect(typeof positionBetween(null, null)).toBe('string')
  })

  it('puts a new position strictly between its neighbours', () => {
    const a = positionBetween(null, null)
    const c = positionBetween(a, null)
    const b = positionBetween(a, c)
    expect(a < b && b < c).toBe(true)
    expect(positionBetween(null, a) < a).toBe(true)
  })

  it('refuses neighbours in the wrong order', () => {
    const a = positionBetween(null, null)
    const b = positionBetween(a, null)
    expect(() => positionBetween(b, a)).toThrow()
    expect(() => positionBetween(a, a)).toThrow()
  })

  it('stays sorted after many random insertions at random places', () => {
    let seed = 42
    const rand = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296
    const list: string[] = []
    for (let i = 0; i < 500; i++) {
      const at = Math.floor(rand() * (list.length + 1))
      list.splice(at, 0, positionBetween(list[at - 1] ?? null, list[at] ?? null))
    }
    expect(list).toEqual([...list].sort())
    expect(new Set(list).size).toBe(list.length)
  })

  it('orders equal positions from two devices the same way regardless of input order', () => {
    const shared = positionBetween(null, null)
    const x = { id: 'xxx', position: shared }
    const y = { id: 'yyy', position: shared }
    const z = { id: 'zzz', position: positionBetween(shared, null) }
    const one = [z, y, x].sort(compareByPosition).map(s => s.id)
    const two = [x, z, y].sort(compareByPosition).map(s => s.id)
    expect(one).toEqual(['xxx', 'yyy', 'zzz'])
    expect(two).toEqual(one)
  })
})
