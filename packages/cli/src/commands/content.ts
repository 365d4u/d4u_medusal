import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import {
  contentId, reviewSourcePlatform, reviewStatuses, validateDailyManifest, validateReviewManifest,
  type ContentDomain, type DailySummary, type ReviewSummary, type ReviewStatus,
} from '../../../contracts/src/content-cli'
import { api, asJson, output, readJson, saveJson, type Api } from '../runtime'
import { UpgradeRequired } from '../version'
import { checkMediaTools, contentAssets, mediaTools, uploadAssets, type MediaReport } from './media'

interface Flags {
  offline?: boolean
  'dry-run'?: boolean
  'source-platform'?: string
  concurrency?: string
  yes?: boolean
  from?: string
  q?: string
  limit?: string
  offset?: string
  status?: string
}
type Item = ReviewSummary | DailySummary
const key = (domain: ContentDomain) => domain === 'reviews' ? 'reviews' : 'items'
const moderation: Record<string, ReviewStatus> = { approve: 'approved', hide: 'spam', trash: 'trash' }

function scan(domain: ContentDomain, path: string, tools: ReturnType<typeof mediaTools>, source?: string) {
  const name = domain === 'daily' ? 'daily.json' : 'review.json'
  const root = realpathSync(path)
  const dirs = statSync(root).isFile() ? (basename(root) === name ? [dirname(root)] : []) :
    existsSync(join(root, name)) ? [root] : readdirSync(root, { withFileTypes: true })
      .filter(e => e.isDirectory() && existsSync(join(root, e.name, name))).map(e => join(root, e.name)).sort()
  if (!dirs.length) throw new Error('No ' + name + ' in ' + root + ' or its immediate subdirectories')
  const fallback = reviewSourcePlatform(source)
  const seen = new Set<string>()
  return dirs.map(dir => {
    try {
      const raw = readJson(join(dir, name))
      const input = domain === 'daily' ? validateDailyManifest(raw) : validateReviewManifest(raw)
      if ('reviewer_name' in input && !input.source_platform && fallback) input.source_platform = fallback
      const id = 'id' in input ? input.id : undefined
      for (const value of new Set([id, input.source_id])) {
        if (!value) continue
        if (seen.has(value)) throw new Error('Duplicate id or source_id: ' + value)
        seen.add(value)
      }
      const files = contentAssets(domain, dir, input.media ?? [], tools.ffmpeg)
      checkMediaTools(tools, files)
      return { dir, input, files, target: id ?? input.source_id ?? basename(dir) }
    } catch (error) {
      throw new Error(dir + ': ' + (error as Error).message)
    }
  })
}

async function push(domain: ContentDomain, client: Api, batch: ReturnType<typeof scan>, concurrency: number, ffmpeg: boolean) {
  const file = '.d4u-last-' + domain + '-push.json'
  const rows: Item[] = [], media: MediaReport[] = [], ids: string[] = []
  const failed: { target: string; message: string }[] = []
  const save = () => saveJson(file, { api_url: client.url, domain, ids })
  save()
  for (const { dir, input, files, target } of batch) {
    try {
      const replace = await uploadAssets(client, dir, target, files, concurrency, ffmpeg, media)
      const data = { ...input, media: input.media?.map(replace) }
      const payload = domain === 'daily' ? validateDailyManifest(data, false) : validateReviewManifest(data, false)
      const item = await client.request<Item>(domain + '/upsert', payload)
      ids.push(contentId('id' in item ? item.id : item.source_id))
      rows.push(item)
    } catch (error) {
      if (error instanceof UpgradeRequired) throw error
      failed.push({ target, message: (error as Error).message })
    }
    save()
  }
  if (failed.length) process.exitCode = 1
  const before_bytes = media.reduce((n, file) => n + file.before_bytes, 0)
  const after_bytes = media.reduce((n, file) => n + file.after_bytes, 0)
  output({ [key(domain)]: rows, media, before_bytes, after_bytes, failed, batch: file }, () => {
    console.table(rows)
    if (media.length) console.table(media)
    console.log('Media: ' + before_bytes + ' -> ' + after_bytes + ' bytes')
    if (failed.length) console.table(failed)
    if (ids.length) console.log('Review with d4u ' + domain + ' status --from ' + file)
  })
}

function targets(domain: ContentDomain, client: Api, args: string[], file?: string) {
  if (file !== undefined) {
    if (args.length) throw new Error('Choose either IDs or --from')
    const data = readJson(file)
    if (data.api_url && data.api_url !== client.url) throw new Error('Batch belongs to another API environment')
    if (data.domain && data.domain !== domain) throw new Error('Batch belongs to another domain')
    if (!Array.isArray(data.ids)) throw new Error('Expected an ids array in ' + file)
    args = data.ids
  }
  if (!args.length) throw new Error('Specify IDs or --from <batch.json>')
  return [...new Set(args.map(contentId))]
}

async function review(domain: ContentDomain, client: Api, command: string, ids: string[], yes?: boolean) {
  const items: Item[] = [], missing: string[] = []
  let public_url: string | undefined
  for (let i = 0; i < ids.length; i += 30) {
    const query = encodeURIComponent(ids.slice(i, i + 30).join(','))
    const data = await client.request<{ items?: DailySummary[]; reviews?: ReviewSummary[]; missing: string[]; public_url?: string }>(
      domain + '/status?ids=' + query)
    items.push(...(data[key(domain)] ?? []))
    missing.push(...data.missing)
    public_url = data.public_url
  }
  const preview = { [key(domain)]: items, missing, public_url }
  if (command === 'status' || missing.length) {
    if (missing.length) process.exitCode = 1
    return output(preview)
  }
  const canonical = [...new Set(items.map(item => contentId('id' in item ? item.id : item.source_id)))]
  if (!canonical.length) throw new Error('Empty preview. Check the target IDs.')
  if (!yes) {
    const message = 'After explicit confirmation rerun d4u ' + domain + ' ' + command + ' with --yes.'
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      process.exitCode = 2
      return output({ ...preview, confirmation_required: true, message })
    }
    if (asJson) console.error(JSON.stringify(preview))
    else console.table(items)
    const rl = createInterface({ input: process.stdin, output: process.stderr })
    try {
      const answer = await rl.question(command + ' ' + canonical.length + ' ' + domain + ' item(s)? [y/N] ')
      if (!/^y(es)?$/i.test(answer.trim())) return output({ cancelled: true })
    } finally {
      rl.close()
    }
  }
  const action = domain === 'reviews' ? 'moderate' : command
  const field = domain === 'reviews' ? 'updated' : command === 'publish' ? 'published' : 'unpublished'
  const updated: Item[] = [], failed: unknown[] = []
  for (let i = 0; i < canonical.length; i += 30) {
    const result = await client.request<Record<string, Item[]>>(domain + '/' + action,
      { ids: canonical.slice(i, i + 30), status: moderation[command], confirm: true })
    updated.push(...result[field])
    failed.push(...result.failed)
  }
  if (failed.length) process.exitCode = 1
  output({ [field]: updated, failed, public_url })
}

export async function content(domain: ContentDomain, [command, ...args]: string[], flags: Flags) {
  if (command === 'list') {
    if (args.length) throw new Error('Unexpected list arguments')
    const statuses: readonly string[] = domain === 'reviews' ? reviewStatuses : ['all','draft','published']
    const params = new URLSearchParams()
    if (flags.status !== undefined && !statuses.includes(flags.status)) throw new Error('Invalid --status')
    for (const name of ['status','q','limit','offset'] as const) {
      const value = flags[name]
      if (value !== undefined) params.set(name, value)
    }
    if (flags.limit !== undefined && (!/^\d+$/.test(flags.limit) || +flags.limit < 1 || +flags.limit > 100))
      throw new Error('Choose --limit from 1 to 100')
    if (flags.offset !== undefined && !/^\d+$/.test(flags.offset)) throw new Error('Invalid --offset')
    return output(await api().request(domain + '/list' + (params.size ? '?' + params : '')))
  }
  if (command !== 'push' && command !== 'validate') {
    const client = api()
    return review(domain, client, command, targets(domain, client, args, flags.from), flags.yes)
  }
  if (args.length !== 1) throw new Error('Specify one manifest, directory or parent directory')
  const concurrency = Number(flags.concurrency ?? 4)
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32) throw new Error('Choose --concurrency from 1 to 32')
  const checkOnly = command === 'validate' || !!flags['dry-run']
  const client = flags.offline ? undefined : api(checkOnly)
  const media_tools = mediaTools()
  let batch
  try {
    batch = scan(domain, args[0], media_tools, flags['source-platform'])
  } catch (error) {
    process.exitCode = 1
    return output({ valid: false, media_tools, error: (error as Error).message })
  }
  if (client?.configured) await client.request(domain + '/list?limit=1')
  if (checkOnly) {
    const rows = batch.map(({ input, files, target }) => ({
      target, source_id: input.source_id, local_files: files.length,
      ...('reviewer_name' in input ? { source_platform: input.source_platform, rating: input.rating, status: 'pending' } :
        { product_code: input.product_code, completed_at: input.completed_at, status: 'draft' }),
    }))
    return output({ valid: true, media_tools, dry_run: !!flags['dry-run'], [key(domain)]: rows })
  }
  return push(domain, client!, batch, concurrency, media_tools.ffmpeg)
}
