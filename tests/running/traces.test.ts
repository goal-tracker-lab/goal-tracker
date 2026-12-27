import { describe, expect, it } from 'vitest'
import { decodeTraces, encodeTraces } from '../../src/running/traces.ts'

describe('trace codec', () => {
  it('round-trips heart-rate and recovery points', () => {
    const traces = {
      hr: [{ t: -60, bpm: 90 }, { t: 0.5, bpm: 120 }, { t: 3600.25, bpm: 171 }],
      recovery: [{ t: 60, bpm: 150 }, { t: 120, bpm: 130 }],
    }
    expect(decodeTraces(encodeTraces(traces))).toEqual(traces)
  })

  it('round-trips an empty recovery or an empty run', () => {
    expect(decodeTraces(encodeTraces({ hr: [{ t: 1, bpm: 100 }], recovery: [] }))).toEqual({ hr: [{ t: 1, bpm: 100 }], recovery: [] })
    expect(decodeTraces(encodeTraces({ hr: [], recovery: [] }))).toEqual({ hr: [], recovery: [] })
  })

  it('is small: eight bytes per point plus an eight byte header', () => {
    expect(encodeTraces({ hr: Array.from({ length: 3000 }, (_, i) => ({ t: i, bpm: 140 })), recovery: [] }).length).toBe(8 + 3000 * 8)
  })

  it('refuses bytes whose length does not match the header', () => {
    const bytes = encodeTraces({ hr: [{ t: 1, bpm: 100 }, { t: 2, bpm: 101 }], recovery: [] })
    expect(() => decodeTraces(bytes.slice(0, bytes.length - 4))).toThrow(/trace/i)
    expect(() => decodeTraces(new Uint8Array(3))).toThrow(/trace/i)
  })

  it('refuses a reading that does not fit the format instead of storing a different number', () => {
    expect(() => encodeTraces({ hr: [{ t: Number.NaN, bpm: 100 }], recovery: [] })).toThrow(/finite/i)
  })
})
