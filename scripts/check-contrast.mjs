#!/usr/bin/env node
// Checks the colour pairs the app uses against WCAG AA, reading the colours straight from tokens.css so the two can
// not drift apart. Translucent surfaces are composited over the brightest the atmosphere gets (all three glows at
// full strength under the surface), so the numbers are the worst case, not the typical one.
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const css = readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'src/app/styles/tokens.css'), 'utf8')
const root = css.slice(css.indexOf(':root'), css.indexOf('}', css.indexOf(':root')))
const raw = name => { const m = root.match(new RegExp(`--${name}:\\s*([^;]+);`)); if (!m) throw new Error('missing token --' + name); return m[1].trim() }
const parse = value => {
  const hex = value.match(/^#([0-9a-f]{6})$/i)
  if (hex) { const n = parseInt(hex[1], 16); return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: 1 } }
  const rgba = value.match(/^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/)
  if (rgba) return { r: +rgba[1], g: +rgba[2], b: +rgba[3], a: +rgba[4] }
  throw new Error('cannot read colour ' + value)
}
const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 })
const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b) }
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
const t = name => parse(raw(name))

const bg = t('bg')
const glows = ['glow-1', 'glow-2', 'glow-3'].reduce((under, name) => over(t(name), under), bg)
// The phase hues can be brighter than the default ones; take whichever is worst.
const phaseGlows = [...css.matchAll(/html\[data-phase='\w+'\][^{]*\{([^}]*)\}/g)].map(m => {
  const g = n => { const x = m[1].match(new RegExp(`--${n}:\\s*(rgba\\([^)]*\\))`)); return x ? parse(x[1]) : t(n) }
  return ['glow-1', 'glow-2', 'glow-3'].reduce((under, n) => over(g(n), under), bg)
})
const brightest = [glows, ...phaseGlows].sort((a, b) => lum(b) - lum(a))[0]
const card = over(t('card'), brightest), raised = over(t('card-raised'), brightest), sheet = t('sheet'), chrome = over(t('chrome'), brightest)
const accent = t('accent')
const tint = (colour, alpha, under) => over({ ...colour, a: alpha }, under)

const pairs = [
  // [name, foreground, background, minimum]
  ['text on background', t('text'), bg, 4.5], ['text on card', t('text'), card, 4.5], ['text on raised card', t('text'), raised, 4.5],
  ['muted on background', t('muted'), bg, 4.5], ['muted on card', t('muted'), card, 4.5], ['muted on raised card', t('muted'), raised, 4.5],
  ['accent on background', accent, bg, 4.5], ['accent on card', accent, card, 4.5],
  ['on-accent on accent (buttons)', t('on-accent'), accent, 4.5],
  ['danger on background', t('danger'), bg, 4.5], ['danger on danger tint', t('danger'), tint(t('danger'), 0.07, bg), 4.5],
  ['warn on warn chip', t('warn'), tint(t('warn'), 0.13, bg), 4.5], ['accent on accent chip', accent, tint(accent, 0.13, bg), 4.5],
  ['text on sheet', t('text'), sheet, 4.5], ['muted on sheet', t('muted'), sheet, 4.5], ['danger on sheet', t('danger'), sheet, 4.5],
  ['muted on tab bar', t('muted'), chrome, 4.5], ['accent on tab bar', accent, chrome, 4.5],
  ['text on selected choice', t('text'), tint(accent, 0.12, raised), 4.5],
  // Graphics and component boundaries need 3:1.
  ...[1, 2, 3, 4, 5].map(n => [`zone ${n} on background`, t('z' + n), bg, 3]),
  ['accent ring on its track', accent, over(t('line'), bg), 3],
  // Added after an outside review: the same colours where they are really used (on cards and fields, over the brightest glow).
  ['muted footnote over the brightest glow', t('muted'), brightest, 4.5],
  ['placeholder on a field in a card', t('muted'), over(t('field'), card), 4.5], ['placeholder on a field in a sheet', t('muted'), over(t('field'), sheet), 4.5],
  ['accent on raised card (up next, linked run)', accent, raised, 4.5], ['accent on sheet', accent, sheet, 4.5],
  ['danger on danger button over a card', t('danger'), tint(t('danger'), 0.07, card), 4.5], ['danger on danger button over a sheet', t('danger'), tint(t('danger'), 0.07, sheet), 4.5],
  ...[1, 2, 3, 4, 5].map(n => [`zone ${n} on a card`, t('z' + n), card, 3]),
  ['control outline on a field in a card', over(t('outline'), over(t('field'), card)), over(t('field'), card), 3], ['control outline on a field in a sheet', over(t('outline'), over(t('field'), sheet)), over(t('field'), sheet), 3],
  ['control outline on background', over(t('outline'), bg), bg, 3], ['control outline on card', over(t('outline'), card), card, 3], ['control outline on sheet', over(t('outline'), sheet), sheet, 3],
]
let failed = 0
for (const [name, fg, back, min] of pairs) {
  const r = ratio(fg, back)
  const ok = r >= min
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${r.toFixed(2).padStart(5)}:1 (needs ${min})  ${name}`)
}
if (failed) { console.error(`\n${failed} pair(s) below the minimum.`); process.exit(1) }
console.log(`\nAll ${pairs.length} pairs pass.`)
