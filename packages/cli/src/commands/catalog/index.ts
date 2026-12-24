import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import {
  validateCatalogCliHandle, validateCatalogCliProductManifest, validateCatalogCliUpsertPayload,
  type CatalogCliStatusItem, type CatalogCliTaxonomyResponse, type CatalogCliUpsertResult,
  type CatalogCliPublishResult, type CatalogCliPublishPayload,
} from '../../../../contracts/src/catalog-cli'
import { api, asJson, output, readJson, saveJson, type Api } from '../../runtime'
import { UpgradeRequired } from '../../version'
import { cacheProductDimensions, uploadedProductMedia, uploadAssets } from '../media'
import { catalogRefs, inputPath, safePath } from '../../media/inspect'
import { mediaTools, type Tools } from '../../media/spec'
import { preflight, type MediaFlags } from '../../media/plan'
import { MediaRun } from '../../media/report'

const batch = '.d4u-last-push.json'
const next = 'd4u catalog publish --from ' + batch + ' --yes'
const taxonomy = (client: Api) => client.request<CatalogCliTaxonomyResponse>('taxonomy')

async function scan(path: string, tools: Tools, flags: Flags, run: MediaRun, apiUrl?: string, tax?: CatalogCliTaxonomyResponse) {
  const root = inputPath(path)
  const dirs = existsSync(join(root, 'product.json')) ? [root] : readdirSync(root, { withFileTypes: true })
    .filter(e => e.isDirectory() && existsSync(join(root, e.name, 'product.json'))).map(e => join(root, e.name)).sort()
  if (!dirs.length) throw new Error('No product.json in ' + root + ' or its immediate subdirectories')
  const seen = new Set<string>()
  const groups = dirs.map(dir => {
    try {
      const input = validateCatalogCliProductManifest(readJson(safePath(dir, 'product.json')))
      if (seen.has(input.handle)) throw new Error('Duplicate handle: ' + input.handle)
      seen.add(input.handle)
      if (tax) for (const handle of input.categories ?? []) {
        if (!tax.categories.some(c => c.handle === handle)) throw new Error('Unknown category: ' + handle)
      }
      return { dir, input, target: input.handle, refs: catalogRefs(input) }
    } catch (error) {
      throw new Error(dir + ': ' + (error as Error).message)
    }
  })
  return preflight('catalog', groups, tools, flags, run, { apiUrl })
}

function table(items: CatalogCliStatusItem[]) {
  const rows = items.map(p => ({
    ...('action' in p && { action: p.action }),
    handle: p.handle, title: p.title, mode: p.mode, status: p.status,
    USD: p.mode === 'standard' ? (p.price_usd == null ? '-' : 'from $' + p.price_usd.toFixed(2)) :
      (p.deposit_cents == null ? 'quote' : 'deposit $' + (p.deposit_cents / 100).toFixed(2)),
    images: p.image_count, videos: Number(p.has_cover_video) + Number(p.has_detail_video),
    admin: p.admin_url, ...(p.status === 'published' && { store: p.storefront_url }),
  }))
  console.table(rows)
}

function size(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 ** 2) return Math.round(bytes / 1024) + ' KiB'
  return (bytes / 1024 ** 2).toFixed(1) + ' MiB'
}

async function push(client: Api, products: Awaited<ReturnType<typeof scan>>, concurrency: number, run: MediaRun) {
  const pushed: CatalogCliUpsertResult[] = []
  const { media } = run
  const failed: { handle: string; message: string }[] = []
  const save = () => saveJson(batch, { api_url: client.url, handles: pushed.map(p => p.handle), products: pushed })
  save()
  for (const group of products) {
    const { input } = group
    try {
      const replace = await uploadAssets(client, group, concurrency, run)
      const payload = validateCatalogCliUpsertPayload(uploadedProductMedia(input, replace))
      const result = await client.request<CatalogCliUpsertResult>('products/upsert', payload)
      pushed.push(result)
      cacheProductDimensions(group,payload,result)
    } catch (error) {
      if (error instanceof UpgradeRequired) throw error
      failed.push({ handle: input.handle, message: (error as Error).message })
    }
    save()
  }
  if (failed.length) process.exitCode = 1
  output({ products: pushed, ...run.result(), failed, batch, next: pushed.length ? next : undefined }, () => {
    for (const file of media)
      console.log(file.handle + ' / ' + file.name + ': ' + size(file.before_bytes) + ' -> ' + size(file.after_bytes) +
        ' (' + file.content_type + ', ' + file.action + (file.cached ? ', cached' : '') + ') ' + file.reason)
    run.print()
    table(pushed)
    if (failed.length) console.table(failed)
    if (pushed.length) console.log('After review and approval, run ' + next)
  })
}

function targets(client: Api, args: string[], file?: string) {
  if (file) {
    if (args.length) throw new Error('Choose either handles or --from')
    const data = readJson(file)
    if (data.api_url && data.api_url !== client.url) throw new Error('Batch belongs to another API environment')
    if (!Array.isArray(data.handles)) throw new Error('Expected a handles array in ' + file)
    args = data.handles
  }
  if (!args.length) throw new Error('Specify handles or --from <batch.json>')
  return [...new Set(args.map(validateCatalogCliHandle))]
}

async function status(client: Api, handles: string[]) {
  const items: CatalogCliStatusItem[] = []
  for (let i = 0; i < handles.length; i += 30) {
    const query = encodeURIComponent(handles.slice(i, i + 30).join(','))
    const data = await client.request<{ products: CatalogCliStatusItem[] }>('products/status?handles=' + query)
    items.push(...data.products)
  }
  const rows = new Map(items.map(p => [p.handle, p]))
  const missing = handles.filter(h => !rows.has(h))
  return { products: handles.flatMap(h => rows.has(h) ? [rows.get(h)!] : []), missing }
}

async function review(client: Api, handles: string[], publish: boolean, yes?: boolean) {
  const preview = await status(client, handles)
  if (!publish || preview.missing.length) {
    if (preview.missing.length) process.exitCode = 1
    return output(preview, () => {
      table(preview.products)
      if (preview.missing.length) console.error('Missing products: ' + preview.missing.join(', '))
    })
  }
  if (!yes) {
    const message = 'Show this preview to the operator. After explicit confirmation, rerun catalog publish with --yes.'
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      process.exitCode = 2
      return output({ ...preview, confirmation_required: true, message }, () => {
        table(preview.products)
        console.log(message)
      })
    }
    if (asJson) console.error(JSON.stringify(preview))
    else table(preview.products)
    const rl = createInterface({ input: process.stdin, output: process.stderr })
    try {
      const answer = await rl.question('Publish ' + handles.length + ' product(s) to live store? [y/N] ')
      if (!/^y(es)?$/i.test(answer.trim())) return output({ cancelled: true })
    } finally {
      rl.close()
    }
  }
  const payload: CatalogCliPublishPayload = { handles, confirm: true }
  const result = await client.request<CatalogCliPublishResult>('products/publish', payload)
  if (result.failed.length) process.exitCode = 1
  output(result, () => {
    for (const p of result.published) console.log(p.handle + '  ' + p.storefront_url)
    if (result.failed.length) console.table(result.failed)
  })
}

interface Flags extends MediaFlags { offline?: boolean; 'dry-run'?: boolean; concurrency?: string; yes?: boolean; from?: string }

export async function catalog([command, ...args]: string[], flags: Flags) {
  switch (command) {
    case 'taxonomy':
      return output(await taxonomy(api()))
    case 'validate':
    case 'push': {
      if (args.length !== 1) throw new Error('Specify one product directory or parent directory')
      const concurrency = Number(flags.concurrency ?? 4)
      if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32)
        throw new Error('Choose --concurrency from 1 to 32')
      const checkOnly = command === 'validate' || flags['dry-run']
      const client = flags.offline ? undefined : api(checkOnly)
      const tax = client?.configured && !flags['dry-run'] ? await taxonomy(client) : undefined
      const run = new MediaRun()
      const media_tools = mediaTools()
      const showTools = () => console.log('media_tools: sharp=' + media_tools.sharp + ' ffmpeg=' + media_tools.ffmpeg + ' ffprobe=' + media_tools.ffprobe)
      let products
      try {
        products = await scan(args[0], media_tools, flags, run, client?.url, tax)
      } catch (error) {
        process.exitCode = 1
        const message = (error as Error).message
        return output({ valid: false, media_tools, error: message, ...run.result(), failed: [{ message }] }, () => {
          showTools()
          console.error(message)
        })
      }
      if (checkOnly) {
        const rows = products.map(({ input, jobs }) => ({ handle: input.handle, title: input.title,
          mode: input.mode, local_files: jobs.length, ...(command === 'push' && { status: input.status ?? 'draft on create, retain on update' }) }))
        return output({ valid: true, media_tools, taxonomy_checked: !!tax, dry_run: !!flags['dry-run'], products: rows, ...run.result() }, () => {
          showTools()
          console.table(rows)
          if (run.media.length) console.table(run.media)
        })
      }
      return push(client!, products, concurrency, run)
    }
    case 'publish':
    case 'status': {
      const client = api()
      return review(client, targets(client, args, flags.from), command === 'publish', flags.yes)
    }
    default:
      throw new Error('Run d4u --help for catalog commands')
  }
}
