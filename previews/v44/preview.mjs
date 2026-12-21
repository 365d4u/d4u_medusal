// Serve only the two built HTML files, never the repository or local configuration.
import './build.mjs'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'

const host = process.env.HOST || '127.0.0.1'
const port = Number(process.env.PORT || 4324)
const files = new Map(['365D4U.html', 'Review.html'].map(name => [
  '/' + name, new URL('dist/' + name, import.meta.url),
]))
files.set('/', files.get('/365D4U.html'))

createServer((req, res) => {
  const path = files.get(req.url.split('?')[0])
  const body = path && readFileSync(path)
  if (!body || !['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(body ? 405 : 404).end()
    return
  }
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  })
  res.end(req.method === 'HEAD' ? undefined : body)
}).listen(port, host, () => {
  console.log('Desktop  http://' + host + ':' + port + '/Review.html')
  console.log('Mobile   http://' + host + ':' + port + '/365D4U.html#home?channel=reviews')
})
