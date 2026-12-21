import { execFile, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync, copyFileSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import {
  CATALOG_CLI_VIDEO_MAX_BYTES, validateCatalogCliUpsertPayload, type CatalogCliProductManifest, type CliDomain,
} from '../../../contracts/src/catalog-cli'
import {
  ADMIN_IMAGE_MAX_EDGE_PX, STOREFRONT_IMAGE_MAX_EDGE_PX, IMAGE_MAX_BYTES, IMAGE_WEBP_QUALITY, type DirectImageUploadPrepareResponse,
} from '../../../contracts/src/media-upload'
import { storefrontHttpsUrl, storefrontProductVideoUrl } from '../../../contracts/src/storefront'
import { readJson, saveJson, type Api } from '../runtime'
import { contentMediaUrl, isContentVideo, type ContentDomain } from '../../../contracts/src/content-cli'

const MiB = 1024 ** 2
const quality = Math.round(IMAGE_WEBP_QUALITY * 100)
const imageEdge = (domain: CliDomain) => domain === 'reviews' ? STOREFRONT_IMAGE_MAX_EDGE_PX : ADMIN_IMAGE_MAX_EDGE_PX
const profiles = {
  reviews: { edge: 720, crf: 26, audio: '96k', pass: 0 },
  daily: { edge: 1080, crf: 24, audio: '128k', pass: 20 * MiB },
  cover: { edge: 720, crf: 26, audio: '96k', pass: 8 * MiB },
  detail: { edge: 1080, crf: 24, audio: '128k', pass: 20 * MiB },
}
type Slot = keyof typeof profiles
interface Asset {
  domain: CliDomain; name: string; path: string; kind: 'image' | 'video'; slot?: Slot
  type: string; size: number; hash: string; key: string
}
interface Prepared {
  data: Buffer; type: string; filename: string; action: string
  videoHash?: string; streamHash?: string; transcodedHash?: string
}
interface Cached extends Omit<Prepared, 'data'> { url: string; after_bytes: number }
export interface MediaReport {
  handle: string; name: string; before_bytes: number; after_bytes: number
  content_type: string; action: string; cached: boolean
}

const ffmpeg = process.env.D4U_FFMPEG_PATH || 'ffmpeg'
const exec = promisify(execFile)
const loadSharp = (): typeof import('sharp') => require('sharp')

export function mediaTools() {
  const tools = { sharp: false, ffmpeg: spawnSync(ffmpeg, ['-version'], {
    timeout: 5000, stdio: 'ignore', windowsHide: true,
  }).status === 0 }
  try { tools.sharp = typeof loadSharp() === 'function' } catch { /* Reported by preflight below. */ }
  return tools
}

export function checkMediaTools(tools: ReturnType<typeof mediaTools>, files: Asset[]) {
  if (!tools.sharp) throw new Error('Cannot load sharp. Reinstall d4u with d4u upgrade --force before uploading.')
  if (tools.ffmpeg) return
  for (const file of files) {
    if (!file.slot) continue
    if (file.slot === 'reviews') throw new Error(file.name + ': ffmpeg required for review video. Install ffmpeg and retry.')
    const limit = profiles[file.slot].pass
    if (file.type !== 'video/mp4' || file.size > limit)
      throw new Error(file.name + ': ffmpeg required. Install it (macOS: brew install ffmpeg / Windows: winget install Gyan.FFmpeg)' +
        ' or supply a ' + file.slot + ' .mp4 up to ' + limit / MiB + ' MiB.')
  }
}

const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')

function format(bytes: Buffer) {
  if (bytes.subarray(0, 3).equals(Buffer.from([255,216,255]))) return 'image/jpeg'
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png'
  if (/^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) return 'image/gif'
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  if (bytes.length >= 12 && bytes.toString('latin1', 4, 8) === 'ftyp') return 'video/mp4'
  return null
}

// Hash large camera originals with bounded memory, including during offline validation.
function fingerprint(path: string) {
  const hash = createHash('sha256')
  const fd = openSync(path, 'r')
  try {
    const chunk = Buffer.allocUnsafe(1024 * 1024)
    let length = readSync(fd, chunk)
    const type = format(chunk.subarray(0, length))
    while (length) {
      hash.update(chunk.subarray(0, length))
      length = readSync(fd, chunk)
    }
    return { hash: hash.digest('hex'), type }
  } finally {
    closeSync(fd)
  }
}

function inspect(dir: string, name: string, hasFfmpeg: boolean, slot?: Slot, domain: CliDomain = 'catalog'): Asset {
  const path = realpathSync(resolve(dir, name))
  if (relative(dir, path).split(sep)[0] === '..') throw new Error('File outside manifest directory: ' + name)
  const stat = statSync(path)
  const ext = extname(name).toLowerCase()
  const max = slot ? 300 * MiB : ext === '.gif' ? IMAGE_MAX_BYTES : 50 * MiB
  if (!stat.isFile() || !stat.size || stat.size > max) throw new Error('Expected file up to ' + max / MiB + ' MiB: ' + name)
  const { type, hash } = fingerprint(path)
  const kind = slot ? 'video' : 'image'
  if (!type || (slot ? type !== 'video/mp4' || !['.mp4', '.mov'].includes(ext)
    : type !== 'image/' + ext.slice(1).replace(/^jpg$/, 'jpeg')))
    throw new Error('Invalid ' + kind + ' format or extension: ' + name)
  let spec = 'raw'
  if (slot) spec = hasFfmpeg ? 'video:v3:' + slot + ':' + profiles[slot].edge + 'p:' + ext.slice(1) : 'raw:' + slot
  if (!slot && type !== 'image/gif') spec = 'image:v3:' + imageEdge(domain) + ':q' + quality
  return { domain, name, path, kind, slot, size: stat.size, hash, type: ext === '.mov' ? 'video/quicktime' : type, key: domain + ':' + spec + ':' + hash }
}

const identical = 'Cover and detail videos have identical contents'
export function assets(dir: string, input: CatalogCliProductManifest, hasFfmpeg: boolean) {
  const files: Asset[] = []
  const add = (name: string | null | undefined, slot?: Slot) => {
    if (name && !storefrontHttpsUrl(name)) files.push(inspect(dir, name, hasFfmpeg, slot))
  }
  for (const image of new Set([...(input.images ?? []), input.thumbnail])) add(image)
  add(input.catalog_cover_video, 'cover')
  add(input.video, 'detail')
  const videos = files.filter(f => f.slot)
  if (videos.length === 2 && videos[0].hash === videos[1].hash) throw new Error(identical)
  return files
}

export function contentAssets(domain: ContentDomain, dir: string, media: string[], hasFfmpeg: boolean) {
  return media.filter(name => !contentMediaUrl(name))
    .map(name => inspect(dir, name, hasFfmpeg, isContentVideo(name) ? domain : undefined, domain))
}

function original(file: Asset, action: string): Prepared {
  const data = readFileSync(file.path)
  if (digest(data) !== file.hash) throw new Error('File changed after validation: ' + file.name)
  return { data, type: file.type, filename: basename(file.name), action }
}

async function prepareImage(file: Asset): Promise<Prepared> {
  const input = original(file, 'kept original')
  if (file.type === 'image/gif') return { ...input, action: 'GIF passthrough' }
  try {
    const edge = imageEdge(file.domain)
    const image = loadSharp()(input.data)
    const { width, height } = await image.metadata()
    const webp = await image.rotate().resize({
      width: edge, height: edge, fit: 'inside', withoutEnlargement: true,
    }).webp({ quality }).toBuffer()
    if (file.domain === 'catalog' && Math.max(width, height) <= edge && input.data.length <= IMAGE_MAX_BYTES &&
        input.data.length <= webp.length) return input
    return { data: webp, type: 'image/webp', filename: basename(file.name, extname(file.name)) + '.webp', action: 'compressed' }
  } catch (error) {
    throw new Error('sharp failed to compress ' + file.name + ': ' + (error as Error).message)
  }
}

async function prepareVideo(file: Asset, slot: Slot, hasFfmpeg: boolean): Promise<Prepared> {
  if (!hasFfmpeg) return { ...original(file, 'MP4 passthrough, no ffmpeg'), videoHash: file.hash }
  const { audio, pass } = profiles[slot]
  const temp = mkdtempSync(join(tmpdir(), 'd4u-video-'))
  try {
    const source = join(temp, 'input' + extname(file.name))
    const output = join(temp, 'output.mp4')
    copyFileSync(file.path, source)
    if (fingerprint(source).hash !== file.hash) throw new Error('File changed after validation: ' + file.name)
    async function encode(edge: number, crf: number) {
      const even = (side: string) => 'trunc(min(' + edge + ',' + side + ')/2)*2'
      const scale = "scale='if(lte(iw,ih)," + even('iw') + ",-2)':'if(lte(iw,ih),-2," + even('ih') + ")'"
      // Hash the selected input stream independently of MOV/MP4 metadata and the output profile.
      const { stdout } = await exec(ffmpeg, [
        '-nostdin', '-y', '-v', 'error', '-i', source,
        '-map', '0:V:0', '-c', 'copy', '-f', 'hash', '-hash', 'sha256', 'pipe:1',
        '-map', '0:V:0', '-map', '0:a:0?', '-vf', scale, '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-crf', String(crf), '-preset', 'medium', '-movflags', '+faststart', '-c:a', 'aac', '-b:a', audio, output,
      ], { windowsHide: true })
      const streamHash = /^SHA256=([a-f0-9]{64})/im.exec(stdout)?.[1]
      return { size: statSync(output).size, streamHash }
    }
    let { edge } = profiles[slot]
    const { streamHash, size: firstSize } = await encode(edge, profiles[slot].crf)
    let size = firstSize
    if (slot === 'reviews' && size > 10 * MiB) {
      edge = 540
      size = (await encode(edge, 30)).size
      if (size > 10 * MiB) throw new Error('Review video still exceeds 10 MiB at 540p. Trim the clip and retry.')
    }
    if (file.type === 'video/mp4' && file.domain === 'catalog' && file.size <= pass && size > file.size) {
      const encoded = fingerprint(output)
      if (encoded.type !== 'video/mp4') throw new Error('Invalid MP4 output')
      return { ...original(file, 'kept smaller MP4'), videoHash: file.hash, streamHash, transcodedHash: encoded.hash }
    }
    if (size > CATALOG_CLI_VIDEO_MAX_BYTES) throw new Error('Transcoded video exceeds 50 MiB')
    const data = readFileSync(output)
    if (format(data) !== 'video/mp4') throw new Error('Invalid MP4 output')
    return { data, type: 'video/mp4', filename: basename(file.name, extname(file.name)) + '.mp4',
      action: 'transcoded ' + edge + 'p', videoHash: digest(data), streamHash }
  } catch (error) {
    throw new Error('ffmpeg failed for ' + file.name + ': ' + (error as Error).message)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

async function upload(api: Api, file: Asset, prepared: Prepared): Promise<Cached> {
  const { data, ...info } = prepared
  const { type, filename } = info
  const max = file.slot && file.domain !== 'reviews' ? CATALOG_CLI_VIDEO_MAX_BYTES : IMAGE_MAX_BYTES
  const prefix = file.domain === 'catalog' ? '' : file.domain + '/'
  if (!data.length || data.length > max) throw new Error(file.name + ': output must be within ' + max / MiB + ' MiB')
  const { upload_url, upload_ticket, headers } = await api.request<DirectImageUploadPrepareResponse>(prefix + 'media/prepare', {
    kind: file.kind, filename, content_type: type, content_length: data.length,
  })
  const destination = new URL(upload_url)
  if (destination.protocol !== 'https:' && !(destination.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(destination.hostname)))
    throw new Error('Expected a secure PUT URL')
  // Use a separate request, never the authenticated catalog client.
  const result = await fetch(destination, { method: 'PUT', headers, body: new Uint8Array(data),
    redirect: 'error', signal: AbortSignal.any([api.signal, AbortSignal.timeout(280_000)]) })
  if (!result.ok) throw new Error('Direct PUT failed for ' + file.name + ' (HTTP ' + result.status + ')')
  const { url } = await api.request<{ url: string }>(prefix + 'media/complete', { kind: file.kind, upload_ticket })
  if (!(file.kind === 'video' ? storefrontProductVideoUrl(url) : storefrontHttpsUrl(url)) ||
    (file.domain !== 'catalog' && (!contentMediaUrl(url) || isContentVideo(url) !== (file.kind === 'video'))))
    throw new Error('Invalid media URL from API')
  return { ...info, url, after_bytes: data.length }
}

export async function uploadAssets(api: Api, dir: string, handle: string, files: Asset[],
  concurrency: number, hasFfmpeg: boolean, reports: MediaReport[]) {
  const cacheFile = join(dir, '.d4u-upload-cache.json')
  const cache: Record<string, Record<string, Cached>> = existsSync(cacheFile) ? readJson(cacheFile) : {}
  const entries = cache[api.url] ??= {}
  const unique = [...new Map(files.map(f => [f.key, f])).values()]
  const queue = unique.filter(f => !entries[f.key])
  const prepared = new Map<string, Prepared>()
  // Compare both videos before the first PUT, including a previous successful upload on a retry.
  const videos = files.filter(f => f.domain === 'catalog' && f.slot)
  for (const file of videos) {
    if (!entries[file.key]) prepared.set(file.key, await prepareVideo(file, file.slot!, hasFfmpeg))
  }
  if (videos.length === 2) {
    const [a, b] = videos.map(f => entries[f.key] ?? prepared.get(f.key)!)
    if (a.videoHash === b.videoHash || (a.streamHash && a.streamHash === b.streamHash) ||
        (a.transcodedHash ?? a.videoHash) === (b.transcodedHash ?? b.videoHash)) throw new Error(identical)
  }
  const record = (file: Asset, cached: boolean) => {
    const { after_bytes, type, action } = entries[file.key]
    reports.push({ handle, name: file.name, before_bytes: file.size, after_bytes,
      content_type: type, action, cached })
  }
  for (const file of unique) if (entries[file.key]) record(file, true)
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    let file
    while (!api.signal.aborted && (file = queue.shift())) {
      const data = prepared.get(file.key) ?? await (file.slot ? prepareVideo(file, file.slot, hasFfmpeg) : prepareImage(file))
      entries[file.key] = await upload(api, file, data)
      record(file, false)
      saveJson(cacheFile, cache)
    }
  })
  const results = await Promise.allSettled(workers)
  api.signal.throwIfAborted()
  for (const result of results) if (result.status === 'rejected') throw result.reason
  const byName = new Map(files.map(file => [file.name, entries[file.key].url]))
  return (name: string) => byName.get(name) ?? name
}

export async function resolveMedia(api: Api, dir: string, input: CatalogCliProductManifest, files: Asset[],
  concurrency: number, hasFfmpeg: boolean, reports: MediaReport[]) {
  const replace = await uploadAssets(api, dir, input.handle, files, concurrency, hasFfmpeg, reports)
  return validateCatalogCliUpsertPayload({
    ...input, images: input.images?.map(replace),
    thumbnail: input.thumbnail && replace(input.thumbnail),
    catalog_cover_video: input.catalog_cover_video && replace(input.catalog_cover_video),
    video: input.video && replace(input.video),
  })
}
