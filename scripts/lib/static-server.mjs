import { createServer } from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'

const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm',
  '.json': 'application/json', '.map': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
}

/**
 * Serves a folder under a URL prefix with no special headers, the way GitHub Pages does. Returns the site: the server,
 * its port, the list of requested paths and a `pages` switch for imitating a bad connection.
 */
export async function serveStatic(dir, prefix = '/goal-tracker/', port = 0, site = { pages: 'ok' }) {
  const requests = site.requests ?? []
  // site.pages can be set to '503' (error page) or 'hang' (never answers) to imitate a bad connection.
  // Pass the same `site` object again to restart a stopped server on the same port with the same settings.
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    requests.push(path)
    if (!path.startsWith(prefix)) { res.writeHead(404).end(); return }
    if (path === prefix || path.endsWith('/index.html')) {
      if (site.pages === '503') { res.writeHead(503).end('Service unavailable'); return }
      if (site.pages === 'hang') return
    }
    let file = join(dir, path.slice(prefix.length) || 'index.html')
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html')
    if (!file.startsWith(dir) || !existsSync(file)) { res.writeHead(404).end(); return }
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file))
  }).listen(port, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  return Object.assign(site, { server, port: server.address().port, requests, url: `http://127.0.0.1:${server.address().port}${prefix}` })
}
