import { sign } from './container/policy.mjs'

const { PROCESSOR_URL, MEDIA_PROCESSOR_HMAC_SECRET, DOWNLOAD_URL, FILENAME } = process.env
const [action, value, stage = 'wax'] = process.argv.slice(2)
const cleanup = action === 'cleanup'
if (!MEDIA_PROCESSOR_HMAC_SECRET || !PROCESSOR_URL || new URL(PROCESSOR_URL).protocol !== 'https:'
  || (cleanup ? !value : !['process','async-process'].includes(action) || !['image', 'video'].includes(value) || !DOWNLOAD_URL || !FILENAME))
  throw Error('Check environment and arguments in README')

const path = cleanup ? '/poc/cleanup' : action === 'async-process' ? '/jobs' : '/process'
const body = JSON.stringify(cleanup ? { r2_key: value } : {
  key_prefix: 'c365/order-media-poc', stage, filename: FILENAME, download_url: DOWNLOAD_URL, media_kind: value
})
async function call(path, body = '') {
  const method = body ? 'POST' : 'GET'
  const ts = String(Math.floor(Date.now() / 1000))
  const signature = await sign(MEDIA_PROCESSOR_HMAC_SECRET, [ts, method, path, body].join('\n'))
  const res = await fetch(new URL(path, PROCESSOR_URL), { method, redirect: 'error', body: body || undefined,
    headers: { 'Content-Type': 'application/json', 'X-Timestamp': ts, 'X-Signature': signature } })
  if (!res.ok) throw Error('Processor HTTP ' + res.status)
  return res.json()
}
let result = await call(path,body)
while (result.status === 'running') {
  console.error(result.phase ?? 'submitted', result.elapsed_ms ?? 0)
  await new Promise(resolve => setTimeout(resolve, 5000))
  result = await call('/jobs/'+result.slot+'/'+result.job_id)
}
console.log(JSON.stringify(result,null,2))
if (result.status === 'failed') process.exitCode = 1
