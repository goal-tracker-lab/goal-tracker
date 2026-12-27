#!/usr/bin/env node
// Draws the app icons with WebKit from one SVG, so no image tools are needed. Output goes to public/icons.
import { existsSync, readdirSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { webkit } from 'playwright-core'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'public/icons')
mkdirSync(out, { recursive: true })

// A progress ring that is nearly closed, with a rising tick: "goal almost reached".
const svg = (scale) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <rect width="512" height="512" fill="#1f6f5c"/>
  <g transform="translate(256 256) scale(${scale}) translate(-256 -256)" fill="none" stroke="#ffffff" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="256" cy="256" r="150" stroke-width="34" stroke-opacity=".28"/>
    <path d="M256 106 A150 150 0 1 1 106 256" stroke-width="34"/>
    <path d="M200 262 L244 306 L318 214" stroke-width="40"/>
  </g></svg>`

function findWebKit() {
  const cache = join(homedir(), 'Library/Caches/ms-playwright')
  const dirs = existsSync(cache) ? readdirSync(cache).filter(n => n.startsWith('webkit-')).sort().reverse() : []
  for (const d of dirs) if (existsSync(join(cache, d, 'pw_run.sh'))) return join(cache, d, 'pw_run.sh')
}

const browser = await webkit.launch({ executablePath: process.env.WEBKIT_EXECUTABLE ?? findWebKit() })
const jobs = [
  ['icon-192.png', 192, 1], ['icon-512.png', 512, 1], ['apple-touch-icon.png', 180, 1],
  // Maskable icons are cropped by the system, so the drawing stays inside the central 80%.
  ['icon-512-maskable.png', 512, 0.72],
]
for (const [name, size, scale] of jobs) {
  const page = await browser.newPage({ viewport: { width: size, height: size } })
  await page.setContent(`<body style="margin:0;background:#1f6f5c">${svg(scale).replace('width="512" height="512"', `width="${size}" height="${size}"`)}</body>`)
  await page.screenshot({ path: join(out, name) })
  await page.close()
  console.log('wrote', name)
}
await browser.close()
