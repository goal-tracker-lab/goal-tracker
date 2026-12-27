import { describe, expect, it } from 'vitest'
import { checkAnswers, pickWordPositions } from '../../src/app/phrase-check.ts'

const phrase = Array.from({ length: 24 }, (_, i) => `word${i + 1}`).join(' ')

describe('confirming that the recovery phrase was written down', () => {
  it('asks for three different positions, in order, within the phrase', () => {
    for (let seed = 0; seed < 50; seed++) {
      let n = seed
      const positions = pickWordPositions(24, () => ((n = (n * 9301 + 49297) % 233280) / 233280))
      expect(positions).toHaveLength(3)
      expect(new Set(positions).size).toBe(3)
      expect([...positions].sort((a, b) => a - b)).toEqual(positions)
      expect(positions.every(p => p >= 1 && p <= 24)).toBe(true)
    }
  })

  it('can ask for the first and the last word', () => {
    const seen = new Set<number>()
    for (let i = 0; i < 2000; i++) for (const p of pickWordPositions(24, Math.random)) seen.add(p)
    expect(seen.has(1)).toBe(true)
    expect(seen.has(24)).toBe(true)
  })

  it('accepts the right words regardless of case and surrounding spaces', () => {
    expect(checkAnswers(phrase, [2, 9, 24], [' WORD2', 'word9 ', 'Word24'])).toBe(true)
  })

  it('rejects a wrong, missing or swapped word', () => {
    expect(checkAnswers(phrase, [2, 9, 24], ['word2', 'word9', 'word23'])).toBe(false)
    expect(checkAnswers(phrase, [2, 9, 24], ['word2', 'word9', ''])).toBe(false)
    expect(checkAnswers(phrase, [2, 9, 24], ['word9', 'word2', 'word24'])).toBe(false)
    expect(checkAnswers(phrase, [2, 9, 24], ['word2', 'word9'])).toBe(false)
  })
})
