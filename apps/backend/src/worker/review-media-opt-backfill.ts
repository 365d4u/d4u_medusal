import { parseArgs } from 'node:util'
import type { Pool } from 'pg'
import { workerOptions } from './runtime'
import { enqueueReview, sourceKey, type Media } from '../lib/review-media/queue'
import { rollback, snapshot } from '../lib/review-media/store'
import { inspect } from '../lib/review-media/optimize'

export async function backfill(db: Pool, args: string[], probe = inspect) {
  const { values: flags } = parseArgs({ args, options: {
    'dry-run': { type: 'boolean' }, enqueue: { type: 'boolean' }, rollback: { type: 'boolean' },
    all: { type: 'boolean' }, url: { type: 'string' }, limit: { type: 'string' }, only: { type: 'string' },
  } })
  const dry = !!flags['dry-run']
  if (flags.rollback) {
    if (flags.enqueue || flags.only !== undefined || flags.limit !== undefined ||
        !!flags.all === (flags.url !== undefined) || flags.url === '') throw Error('Choose --url ORIGINAL or --all')
    return rollback(db, flags.url, dry)
  }
  const limit = flags.limit === undefined ? Number.MAX_SAFE_INTEGER : Number(flags.limit)
  const only = flags.only ?? 'all'
  if (flags.all || flags.url !== undefined || dry === !!flags.enqueue || !Number.isSafeInteger(limit) ||
      limit <= 0 || !['videos','images','all'].includes(only)) throw Error('Invalid backfill options')
  const { media, state } = await snapshot(db)
  const seen = new Set<string>()
  const pending: (Media & { bytes: number; mime: string })[] = []
  const failed: string[] = []
  let bytes = 0
  let videos = 0
  for (const item of media) {
    if (only !== 'all' && only !== item.type + 's') continue
    if (seen.has(item.url) || state[item.url]?.status === 'rolled_back' ||
        state[item.url]?.status === 'skipped_not_smaller') continue
    seen.add(item.url)
    if (!sourceKey(item)) {
      if (!/\.gif$/i.test(item.url) && !item.url.includes('/c365/review-media-opt/')) failed.push(item.url)
      continue
    }
    try {
      const source = await probe(item)
      if (!source) continue
      if (flags.enqueue) await enqueueReview(db, item)
      pending.push({ type: item.type, url: item.url, bytes: source.size, mime: source.mime })
      bytes += source.size
      if (item.type === 'video') videos++
      if (pending.length >= limit) break
    } catch { failed.push(item.url) }
  }
  return { dryRun: dry, total: pending.length, videos, images: pending.length - videos, bytes, pending, failed }
}

export async function runReviewBackfill(args: string[]) {
  const { pgPool } = await workerOptions()
  try {
    const result = await backfill(pgPool, args)
    console.log(JSON.stringify(result, null, 2))
    if ('failed' in result && result.failed.length) process.exitCode = 1
  } finally { await pgPool.end() }
}
