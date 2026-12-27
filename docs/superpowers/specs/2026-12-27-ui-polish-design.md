# Piece 5: a smoother, more intuitive iOS UI ("Night track")

Goal: the app should feel like a native iPhone app: clear hierarchy, big readable numbers, one coherent colour
language, motion that explains what changed, and no accordions. Functionality and data do not change.

## What is wrong today (verified on screenshots, 2026-12-27)

- Today is a wall of instruction text with a native dropdown under every session; nothing says how the week is going.
- Plan uses `<details>` accordions (ruled out). Four screens use native `<select>` for choices.
- The tab bar is text only, flat and white. Screens swap instantly; there is no sense of place or direction.
- Numbers (distance, pace, progress) are body-sized; there is no hierarchy and no colour identity.
- Feedback is inline text ("Saved.") that appears and stays; there are no toasts, sheets or pressed states.
- iOS integration is thin: no dark launch colour (white flash), light-only, no status-bar consideration.

## Decision

**Night track** (chosen by the user from two mockups): always dark, like the Japan and Taiwan apps. Deep ink
background, soft coloured glows behind the content, hairline translucent cards, one mint accent, a floating glass tab
bar. The light variant is not built; `color-scheme: dark` only (this also keeps Safari's Adaptive Dark Mode away).

## Design system

- **Colour** (OKLCH with sRGB fallbacks; the glow hue follows the training phase: Rebound blue-teal, Build mint,
  Sharpen amber). Text on background and on cards must pass 4.5:1 (3:1 for large and for graphics); a script checks the
  tokens. Mint = progress and primary actions only. Red only for destructive actions and errors. Colour is never the
  only carrier: zones are numbered and listed in words, progress has numbers beside it.
- **Zone ramp** (1 to 5): blue, teal, yellow, orange, red, each at least 3:1 against the card, adjacent segments
  separated by a 2 px gap, the zone number printed in segments wide enough, and the list below gives the same facts.
- **Type**: system SF stack. Large title 34/41 semibold, headline 17/22 semibold, body 17/22, subhead 15/20,
  footnote 13/18, caption 11/13 minimum. Numerals use `tabular-nums` and tight tracking; hero numerals are 40 to 56 px.
  No weights below 400. Inputs stay 16 px+ so iOS does not zoom.
- **Shape**: concentric radii (card 22, inner 14, capsule for controls); `corner-shape` is not used.
- **Material rule** (Apple, WWDC25): glass only on the floating layer (tab bar, toasts); content cards are flat
  translucent fills with a hairline, never blurred; no glass on glass. Under `html.vt-live` the glass becomes opaque
  (WebKit drops backdrop blur during view transitions, bug 302256).
- **Atmosphere**: one fixed layer behind everything: flat `--bg` with 2 to 3 radial glows placed below the status-bar
  strip (iOS samples the top strip for the status bar, so it stays flat). The glow crossfades when the phase changes and
  drifts a few pixels with scroll (scroll-driven animation, Safari 26+, with a static fallback).
- **Motion tokens**: springs sampled into `linear()` (smooth, snappy, bouncy; copied from the Japan app where they were
  tested on iOS), durations 180 to 420 ms, enter faster than exit, no motion on frequent micro-actions beyond a pressed
  scale. `prefers-reduced-motion`: movement becomes a short fade, no springs, no scroll drift.
- **Haptics**: none. The Vibration API does not exist on iOS and the hidden-switch trick is dead (see memory).

## Navigation and motion

- **Floating tab bar**: five tabs with SF-style icons and one-word labels (HIG: five or fewer), a sliding active
  indicator moved with a spring, safe-area aware. It dims its labels, not its position, while scrolling.
- **Tab change**: a same-document view transition with direction (slides 16 px and fades, away from the previous tab's
  index). Chrome (tab bar, title bar) has its own `view-transition-name` while a transition runs so it stays put.
- **Push and pop** (list to detail and back): the new screen slides in from the right while the old one moves left 25%
  and dims; back reverses. Same mechanism, `types` carry `push` or `pop`.
- **Large title** collapses to an inline title with a soft top edge as the page scrolls (scroll-driven animation;
  without support the large title just scrolls away).
- **Content reveal**: a screen's title and chrome render immediately; data blocks rise in with a short stagger once
  loaded (CSS keyframes, `sibling-index()` where available). No skeleton blocks, no layout jump.
- **Sheets** replace native selects and inline panels: grabber, scrim, drag to dismiss with a spring, focus trapped and
  returned, Escape closes, safe-area and keyboard aware (`visualViewport`), an alternative to the swipe (Cancel/Done).
  A destructive choice uses an action-sheet style (destructive first, Cancel last).
- **Toasts** for completed actions ("Saved", "Merged"), announced to screen readers, auto-dismiss, never blocking.
- **Pressed states**: controls scale to 0.97 with a spring; the done-check on a session pops with a small overshoot.

## Screens

- **Today**: date and title with a sync chip; a week card (progress ring, sessions left, the next session with a primary
  "Log this session" action); the latest run as big numerals plus the zone bar; goal rings. Empty states explain what
  to do and offer the one action.
- **Runs**: header actions "Import" and "Log run"; each row shows day, big distance, pace, time, average heart rate and
  a mini zone bar. Import opens a sheet (date filter plus Choose a file). Run detail pushes in: hero numerals,
  zones card, heart-rate chart with a gradient fill, treadmill details as a grouped form, merge and remove.
- **Goals**: ring cards (progress, target, latest); New goal is a sheet; detail pushes in with the chart.
- **Plan**: a week strip (1 to 8, current week marked, swipe or tap) replaces the accordions; the selected week shows
  its session cards. Tapping a card opens a sheet with the full instructions, the done toggle and "Link a run" as a
  list (replaces the native select).
- **Settings**: grouped inset lists with section headers (Sync, Running, Recovery, Backup, Data); destructive actions
  confirm in an action sheet.
- **Welcome / Damaged**: same visual language, calmer motion.

## iOS integration

`theme-color` and `background_color` set to the dark ink; the head loads the stylesheet render-blocking (no inline
styles under the CSP) so the first paint is dark; startup images are attempted only after the main work and only with
width and pixel-ratio queries (iOS 27.0.1 never matches `device-height` queries, bug 326500). Status bar stays the
default style over a flat top strip. No `interactive-widget` token, no `content-visibility`, no nested view-transition
groups, no cross-document transitions (not needed for one page).

## Accessibility

44 pt targets; `prefers-reduced-motion` and `prefers-contrast: more` (opaque bar, stronger borders) are handled;
every graphic has a text equivalent; sheets are `role="dialog"` with a label; the tab bar is a `nav` with
`aria-current`; focus rings stay visible. VoiceOver order follows visual order.

## Out of scope

Light theme, photography, haptics, a router/URL per screen, new data features.

## Staging and verification

1. **Foundation**: tokens, base, atmosphere, icons, tab bar, screen header, view-transition helper, toasts.
2. **Screens**: Today, Plan, Goals, Runs (list and detail), Settings, Welcome, restyled with shared components.
3. **Sheets and push/pop**: Sheet, action sheet, replace the selects, import and new-goal sheets.
4. **Verify**: unit tests for pure helpers, the app e2e updated to the new structure (kept green after each stage),
   a contrast script over the tokens, screenshot review, the iPhone and iPad simulators (real Safari), reduced-motion
   and increased-contrast runs, an independent UI review and an accessibility review.

Each stage ends with the suites green and a commit.

## Outcome notes

- Tokens are written as hex (derived from OKLCH) so `scripts/check-contrast.mjs` can read them; it composites
  translucent surfaces over the brightest atmosphere, which is why the glows are dimmer and `--muted` is lighter than
  first drafted. Controls use a stronger `--outline` edge (3:1).
- Verified in real iOS Safari on the iPhone 17 Pro and iPad mini simulators (whole product walk-through, pairing,
  offline, relaunch). The simulator driver needed three fixes: the log address in the CSP of the phone copy, Safari
  launched before the page is opened, and the new selectors.
- Still not verified on a physical device: standalone (Home Screen) status bar, and whether `black-translucent` is
  honoured on the current iOS.
