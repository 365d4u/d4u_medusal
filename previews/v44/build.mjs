// Build the standalone mobile and desktop previews using only Node.js.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { Script } from 'node:vm'

const file = path => new URL(path, import.meta.url)
const read = path => readFileSync(file(path), 'utf8')
const data = name => JSON.parse(read('data/' + name + '.json'))
const json = value => JSON.stringify(value).replaceAll('<', '\\u003c')
const mime = { webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', woff2: 'font/woff2' }

function embed(path) {
  const format = mime[path.split('.').pop()]
  if (!format || !/^assets\/[\w-]+\.\w+$/.test(path)) throw Error('Invalid asset ' + path)
  return 'data:' + format + ';base64,' + readFileSync(file(path)).toString('base64')
}
const inline = text => text.replace(/assets\/[\w-]+\.(?:png|webp|jpg|woff2)\b/g, embed)
const order = JSON.parse(read('src/order.json'))
const combine = group => order[group].map(name => read('src/' + group + '/' + name)).join('\n')

const products = data('products')
const assets = Object.fromEntries(Object.entries(data('assets')).map(([id, path]) => [id, embed(path)]))
const ready = data('ready')
const catalog = { products, assets, icons: data('icons'), media: data('media'), productURL: data('productURL') }
const routes = data('routes')
for (const p of products) {
  if (!assets[p.id] || !catalog.media[p.id] || !catalog.productURL[p.id] || !routes.views[p.id]) {
    throw Error('Missing product data for ' + p.id)
  }
  if ((p.kind === 'ready') !== ready.includes(p.id)) throw Error('Check availability of ' + p.id)
}
const reviews = data('reviews').map(review => ({ ...review, src: embed(review.src) }))
const script = [
  "'use strict';",
  'const {products,assets:A,icons:I,media,productURL}=' + json(catalog) + ';',
  'const clientOrders=' + json(data('completed')) + ';',
  'const stories25=' + json(data('stories')) + ';',
  'A.CD26JUL1393=A.finished8;',
  'const mockViews22=' + json(data('mock-views')) + ';',
  'const extraReviews24=' + json(reviews) + ';',
  inline(combine('scripts')),
].join('\n')
const mobile = read('src/365D4U.html')
  .replace('__STYLES__', () => inline(combine('styles')))
  .replace('__SCRIPT__', () => script)
const desktop = read('src/Review.html')
  .replace('__READY_IDS__', () => json(ready))
  .replace('__QR_MAP__', () => json(routes))

mkdirSync(file('dist/'), { recursive: true })
for (const [name, html] of [['365D4U.html', mobile], ['Review.html', desktop]]) {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  if (!scripts.length || /__(STYLES|SCRIPT|READY_IDS|QR_MAP)__/.test(html)) {
    throw Error('Invalid HTML template in ' + name)
  }
  for (const [, code] of scripts) new Script(code, { filename: name })
  writeFileSync(file('dist/' + name), html)
  console.log('Built dist/' + name)
}
