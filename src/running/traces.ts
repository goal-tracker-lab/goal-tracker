/** How long after a run ends the importers keep heart-rate readings as recovery. */
export const recoverySeconds = 300

/** One reading per time, in time order; a later duplicate replaces an earlier one. */
export function uniquePoints(points: Point[]): Point[] {
  return [...new Map(points.map(p => [p.t, p])).values()].sort((a, b) => a.t - b.t)
}

export interface Point { t: number; bpm: number }
export interface Traces { hr: Point[]; recovery: Point[] }

/** Seconds after the run's start (heart rate) or end (recovery), and the reading. */
const headerBytes = 8
const pointBytes = 8

/** uint32 hrCount, uint32 recoveryCount, then little-endian float32 (t, bpm) pairs: heart rate first. */
export function encodeTraces({ hr, recovery }: Traces): Uint8Array {
  const out = new Uint8Array(headerBytes + (hr.length + recovery.length) * pointBytes)
  const view = new DataView(out.buffer)
  view.setUint32(0, hr.length, true)
  view.setUint32(4, recovery.length, true)
  let at = headerBytes
  for (const point of [...hr, ...recovery]) {
    if (!Number.isFinite(point.t) || !Number.isFinite(point.bpm)) throw new Error('A trace point must have finite numbers.')
    view.setFloat32(at, point.t, true)
    view.setFloat32(at + 4, point.bpm, true)
    at += pointBytes
  }
  return out
}

export function decodeTraces(bytes: Uint8Array): Traces {
  if (bytes.length < headerBytes) throw new Error('The trace data is too short.')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const hrCount = view.getUint32(0, true)
  const recoveryCount = view.getUint32(4, true)
  if (bytes.length !== headerBytes + (hrCount + recoveryCount) * pointBytes) throw new Error('The trace data length does not match its header.')
  const read = (from: number, count: number): Point[] =>
    Array.from({ length: count }, (_, i) => ({ t: view.getFloat32(from + i * pointBytes, true), bpm: view.getFloat32(from + i * pointBytes + 4, true) }))
  return { hr: read(headerBytes, hrCount), recovery: read(headerBytes + hrCount * pointBytes, recoveryCount) }
}
