import { get } from 'node:https'
import { lookup } from 'node:dns'
import { BlockList } from 'node:net'
import { createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { allowedUrl } from './policy.mjs'

const blocked = new BlockList()
for (const cidr of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3'
]) {
  const [address, mask] = cidr.split('/')
  blocked.addSubnet(address, Number(mask))
}

// Check the address used for the actual socket, avoiding a second DNS resolution.
function publicLookup(host, options, done) {
  lookup(host, { family: 4 }, (err, address) => {
    if (err || blocked.check(address)) return done(new Error('Unavailable host'))
    done(null, address, 4)
  })
}

export function failure(status) {
  return Object.assign(new Error('Processing failed'), { status })
}

export function openSource(url, signal) {
  return new Promise((resolve, reject) => {
    const req = get(url, { signal, family: 4, agent: false, lookup: publicLookup }, resolve)
    req.setTimeout(60000, () => req.destroy(failure(504)))
    req.on('error', reject)
  })
}

export async function download(job, file, hosts, abort, open = openSource) {
  const signal = AbortSignal.any([abort, AbortSignal.timeout(600000)])
  let url = job.download_url
  for (let hop = 0; hop <= 5; hop++) {
    if (!allowedUrl(url, hosts)) throw failure(400)
    const res = await open(url, signal)
    try {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        url = new URL(res.headers.location, url).href
        continue
      }
      if (res.statusCode !== 200) throw failure(502)
      if (Number(res.headers['content-length']) > job.max_bytes) throw failure(413)
      let count = 0
      await pipeline(res, async function* (source) {
        for await (const chunk of source) {
          count += chunk.length
          if (count > job.max_bytes) throw failure(413)
          yield chunk
        }
      }, createWriteStream(file), { signal })
      if (!count) throw failure(422)
      return count
    } finally { res.destroy() }
  }
  throw failure(400)
}
