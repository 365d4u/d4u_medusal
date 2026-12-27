import { get as httpsGet } from 'node:https'
import { atomic } from './state.mjs'
import { createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { setTimeout as sleep } from 'node:timers/promises'

export const defaultBase = 'https://bj21063.api.aliyunfile.com'

export function sourceUpdatedAt(file) {
  return sourceTime(file.updated_at)
}

export function sourceTime(value) {
  return typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString() : null
}

export async function parallel(items, concurrency, fn) {
  const queue = items.values()
  let failure
  await Promise.all(Array.from({ length: Math.min(items.length, concurrency) }, async () => {
    for (const item of queue) {
      if (failure) break
      try { await fn(item) } catch (error) { failure = error }
    }
  }))
  if (failure) throw failure
}

class DownloadRejected extends Error {}

function secureUrl(value, base) {
  if (typeof value === 'string' && value.trim() && URL.canParse(value, base)) {
    const url = new URL(value, base)
    if (url.protocol === 'https:' && !url.username && !url.password) return url
  }
  throw new DownloadRejected('Invalid download URL')
}

async function streamDownload(get, initial, tmp) {
  let url = secureUrl(initial)
  const signal = AbortSignal.timeout(900_000)
  for (let hop = 0; hop <= 5; hop++) {
    const response = await new Promise((resolve, reject) => {
      const req = get(url, { agent: false, signal, timeout: 60_000 }, resolve)
      req.once('error', reject)
      req.once('timeout', () => req.destroy(new Error('Download timeout')))
    })
    const status = response.statusCode
    if (status === 200) {
      await pipeline(response, createWriteStream(tmp, { mode: 0o600 }), { signal })
      if (!response.complete) throw new Error('Incomplete download')
      return
    }
    response.destroy()
    if ([301, 302, 303, 307, 308].includes(status)) {
      url = secureUrl(response.headers.location, url)
      continue
    }
    if (status === 429 || status >= 500) throw new Error('Retry download')
    throw new DownloadRejected('PDS HTTP ' + status)
  }
  throw new DownloadRejected('Too many download redirects')
}

export function createClient({
  base = process.env.PDS_BASE_URL || defaultBase, drive = '1070',
  concurrency = 4, request = fetch, get = httpsGet, wait = sleep,
} = {}) {
  const key = process.env.PDS_API_KEY
  if (!key) throw new Error('Missing PDS_API_KEY')
  const origin = new URL(base)
  if (origin.protocol !== 'https:' || origin.username || origin.password) throw new Error('Invalid endpoint')
  let active = 0
  const queue = []
  async function limited(task) {
    if (active >= concurrency) await new Promise(resolve => queue.push(resolve))
    else active++
    try {
      return await task()
    } finally {
      if (queue.length) queue.shift()()
      else active--
    }
  }
  const run = (url, options, consume) => limited(async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      let status
      try {
        const response = await request(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(900000) })
        if (response.ok) return await consume(response)
        status = response.status
        await response.body?.cancel()
      } catch { /* Never propagate signed URLs or response bodies. */ }
      if (status && status !== 429 && status < 500) throw new Error('PDS HTTP ' + status)
      if (attempt < 4) await wait(500 * 2 ** attempt)
    }
    throw new Error('PDS retries exhausted')
  })
  const post = (method, body = {}) => run(new URL('/v2/file/' + method, origin), {
    method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ drive_id: drive, ...body }),
  }, response => response.json())
  const listFiles = (parent_file_id, marker = '') => post('list', {
    parent_file_id, marker, limit: 200, order_by: 'name', order_direction: 'ASC',
  })
  const getDownloadUrl = (file_id, drive_id = drive) => post('get_download_url', { drive_id, file_id, expire_sec: 900 })
  return {
    listFiles,
    async listAllFiles(parent) {
      const files = [], seen = new Set()
      let marker = ''
      do {
        if (seen.has(marker)) throw new Error('Repeated marker')
        seen.add(marker)
        const page = await listFiles(parent, marker)
        files.push(...page.items)
        marker = page.next_marker
      } while (marker)
      return files
    },
    getLastCursor: () => post('get_last_cursor'),
    listDelta: cursor => post('list_delta', { cursor, limit: 200 }),
    getFile: file_id => post('get', { file_id }),
    searchFiles: (query, marker = '', order_by = 'created_at DESC') =>
      post('search', { query, marker, limit: 100, order_by }),
    getDownloadUrl,
    async downloadToFile(id, path, driveId) {
      const { url } = await getDownloadUrl(id, driveId)
      await limited(() => atomic(path, async tmp => {
        for (let attempt = 0; ; attempt++) {
          try {
            return await streamDownload(get, url, tmp)
          } catch (error) {
            if (error instanceof DownloadRejected) throw error
            if (['ENOSPC', 'EACCES', 'EROFS'].includes(error.code)) throw new Error('Download write failed')
            if (attempt === 3) throw new Error('PDS retries exhausted')
            await wait(500 * 2 ** attempt)
          }
        }
      }))
    },
  }
}
