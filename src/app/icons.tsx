import type { JSX } from 'preact'

/**
 * The few symbols the app needs, drawn on a 24-unit grid with round strokes. Shapes marked `f` take a soft fill when
 * the icon sits in a selected tab, which is how a filled symbol is suggested without a second set of drawings.
 */
const shapes = {
  today: <><circle class="f" cx="12" cy="12" r="4.6" /><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7" /></>,
  runs: <><path d="M3 17.5l5.2-6.4 4 3.2L17 6.5l4 4.6" /><path class="f" d="M3 17.5l5.2-6.4 4 3.2L17 6.5l4 4.6V20H3z" stroke="none" /></>,
  goals: <><circle cx="12" cy="12" r="8.6" /><circle class="f" cx="12" cy="12" r="4.6" /><circle cx="12" cy="12" r="1" /></>,
  plan: <><rect class="f" x="3.8" y="5" width="16.4" height="15" rx="3.4" /><path d="M3.8 10h16.4M8.5 3v4M15.5 3v4" /></>,
  settings: <><path d="M4 7h9M17 7h3M4 17h3M11 17h9M4 12h3M11 12h9" /><circle class="f" cx="15" cy="7" r="2.2" /><circle class="f" cx="9" cy="17" r="2.2" /><circle class="f" cx="9" cy="12" r="0" /></>,
  back: <path d="M15 5l-7 7 7 7" />,
  forward: <path d="M9 5l7 7-7 7" />,
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
} satisfies Record<string, JSX.Element>

export type IconName = keyof typeof shapes

export function Icon({ name, size = 24 }: { name: IconName; size?: number }) {
  return (
    <svg class="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
      {shapes[name]}
    </svg>
  )
}
