import { sign } from './container/policy.mjs'

const { PROCESSOR_URL, MEDIA_PROCESSOR_HMAC_SECRET, DOWNLOAD_URL, FILENAME } = process.env
const [action, value, stage = 'wax'] = process.argv.slice(2)
const cleanup = action === 'cleanup'
if (!MEDIA_PROCESSOR_HMAC_SECRET || !PROCESSOR_URL || new URL(PROCESSOR_URL).protocol !== 'https:'
  || (cleanup ? !value : action !== 'process' || !['image', 'video'].includes(value) || !DOWNLOAD_URL || !FILENAME))
  throw Error('Check environment and arguments in README')

const path = cleanup ? '/poc/cleanup' : '/process'
const body = JSON.stringify(cleanup ? { r2_key: value } : {
  key_prefix: 'c365/order-media-poc', stage, filename: FILENAME, download_url: DOWNLOAD_URL, media_kind: value
})
const ts = String(Math.floor(Date.now() / 1000))
const signature = await sign(MEDIA_PROCESSOR_HMAC_SECRET, [ts, 'POST', path, body].join('\n'))
const res = await fetch(new URL(path, PROCESSOR_URL), { method: 'POST', redirect: 'error', body,
  headers: { 'Content-Type': 'application/json', 'X-Timestamp': ts, 'X-Signature': signature } })
if (!res.ok) throw Error('Processor HTTP ' + res.status)
console.log(JSON.stringify(await res.json(), null, 2))
