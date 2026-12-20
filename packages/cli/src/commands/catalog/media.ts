import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import {
  CATALOG_CLI_VIDEO_MAX_BYTES, validateCatalogCliUpsertPayload, type CatalogCliProductManifest,
} from '../../../../contracts/src/catalog-cli'
import {
  ADMIN_IMAGE_MAX_EDGE_PX, IMAGE_MAX_BYTES, IMAGE_WEBP_QUALITY, type DirectImageUploadPrepareResponse,
} from '../../../../contracts/src/media-upload'
import { storefrontHttpsUrl, storefrontProductVideoUrl } from '../../../../contracts/src/storefront'
import { readJson, saveJson, type Api } from '../../runtime'

type Kind = 'image' | 'video'
interface Asset { name: string; path: string; kind: Kind; hash: string; type: string }
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')

function format(bytes: Buffer) {
  if (bytes.subarray(0, 3).equals(Buffer.from([255,216,255]))) return 'image/jpeg'
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png'
  if (/^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) return 'image/gif'
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  if (bytes.length >= 12 && bytes.toString('latin1', 4, 8) === 'ftyp') return 'video/mp4'
  return null
}

function inspect(dir: string, name: string, kind: Kind): Asset {
  const path = realpathSync(resolve(dir, name))
  if (relative(dir, path).split(sep)[0] === '..') throw new Error('File outside product directory: ' + name)
  const stat = statSync(path)
  const max = kind === 'image' ? IMAGE_MAX_BYTES : CATALOG_CLI_VIDEO_MAX_BYTES
  if (!stat.isFile() || !stat.size || stat.size > max) throw new Error('Expected file up to ' + (max / 1024 ** 2) + ' MiB: ' + name)
  const bytes = readFileSync(path)
  const type = format(bytes)
  const extension = extname(path).slice(1).toLowerCase().replace(/^jpg$/, 'jpeg')
  if (!type || type !== kind + '/' + extension) throw new Error('Invalid ' + kind + ' format or extension: ' + name)
  return { name, path, kind, type, hash: digest(bytes) }
}

export function assets(dir: string, input: CatalogCliProductManifest) {
  const files: Asset[] = []
  const add = (name: string | null | undefined, kind: Kind) => {
    if (name && !storefrontHttpsUrl(name)) files.push(inspect(dir, name, kind))
  }
  for (const image of new Set([...(input.images ?? []), input.thumbnail])) add(image, 'image')
  add(input.catalog_cover_video, 'video')
  add(input.video, 'video')
  const videos = files.filter(f => f.kind === 'video')
  if (videos.length === 2 && videos[0].hash === videos[1].hash) throw new Error('Cover and detail videos have identical contents')
  return files
}

async function prepare(file: Asset) {
  const data = readFileSync(file.path)
  if (digest(data) !== file.hash) throw new Error('File changed after validation: ' + file.name)
  const original = { data, type: file.type, filename: basename(file.path) }
  if (file.kind === 'video' || file.type === 'image/gif') return original
  let sharp
  try { sharp = require('sharp') } catch { return original }
  const webp: Buffer = await sharp(data).rotate().resize({
    width: ADMIN_IMAGE_MAX_EDGE_PX, height: ADMIN_IMAGE_MAX_EDGE_PX, fit: 'inside', withoutEnlargement: true,
  }).webp({ quality: Math.round(IMAGE_WEBP_QUALITY * 100) }).toBuffer()
  return webp.length < data.length
    ? { data: webp, type: 'image/webp', filename: basename(file.path, extname(file.path)) + '.webp' }
    : original
}

async function upload(api: Api, file: Asset) {
  const { data, type, filename } = await prepare(file)
  const { upload_url, upload_ticket, headers } = await api.request<DirectImageUploadPrepareResponse>('media/prepare', {
    kind: file.kind, filename, content_type: type, content_length: data.length,
  })
  const destination = new URL(upload_url)
  if (destination.protocol !== 'https:' && !(destination.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(destination.hostname)))
    throw new Error('Expected a secure PUT URL')
  // Use a separate request, never the authenticated catalog client.
  const result = await fetch(destination, { method: 'PUT', headers, body: new Uint8Array(data),
    redirect: 'error', signal: AbortSignal.timeout(280_000) })
  if (!result.ok) throw new Error('Direct PUT failed for ' + file.name + ' (HTTP ' + result.status + ')')
  const { url } = await api.request<{ url: string }>('media/complete', { kind: file.kind, upload_ticket })
  if (!(file.kind === 'video' ? storefrontProductVideoUrl(url) : storefrontHttpsUrl(url))) throw new Error('Invalid media URL from API')
  return url
}

export async function resolveMedia(api: Api, dir: string, input: CatalogCliProductManifest, files: Asset[], concurrency: number) {
  const cacheFile = join(dir, '.d4u-upload-cache.json')
  const cache: Record<string, Record<string, string>> = existsSync(cacheFile) ? readJson(cacheFile) : {}
  const urls = cache[api.url] ??= {}
  const queue = [...new Map(files.map(f => [f.hash, f])).values()].filter(f => !urls[f.hash])
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    let file
    while ((file = queue.shift())) {
      urls[file.hash] = await upload(api, file)
      saveJson(cacheFile, cache)
    }
  })
  const results = await Promise.allSettled(workers)
  for (const result of results) if (result.status === 'rejected') throw result.reason
  const byName = new Map(files.map(file => [file.name, urls[file.hash]]))
  const replace = (name: string) => byName.get(name) ?? name
  return validateCatalogCliUpsertPayload({
    ...input, images: input.images?.map(replace),
    thumbnail: input.thumbnail && replace(input.thumbnail),
    catalog_cover_video: input.catalog_cover_video && replace(input.catalog_cover_video),
    video: input.video && replace(input.video),
  })
}
