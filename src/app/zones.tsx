import type { ZoneRow } from './running/format.ts'

/** Time in each heart-rate zone as a bar. Decoration only: the zone list beside it says the same in words. */
export function ZoneBar({ rows, thin }: { rows: ZoneRow[]; thin?: boolean }) {
  // Spans, not divs: a bar sits inside a run row, which is a button, and a button may only hold inline content.
  return (
    <span class={`zonebar${thin ? ' thin' : ''}`} aria-hidden="true">
      {rows.map(z => z.seconds > 0 && <span key={z.zone} class={`z${z.zone}`} style={{ flexGrow: z.seconds }} />)}
    </span>
  )
}
