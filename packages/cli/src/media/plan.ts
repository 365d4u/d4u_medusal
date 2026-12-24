import { existsSync } from 'node:fs'
import { dirname, extname } from 'node:path'
import type { CliDomain } from '../../../contracts/src/catalog-cli'
import { contentMediaUrl, isContentVideo } from '../../../contracts/src/content-cli'
import { storefrontHttpsUrl, storefrontProductVideoUrl } from '../../../contracts/src/storefront'
import { readJson } from '../runtime'
import { encode, outputDimensions, passthrough, streamHash, type Prepared } from './encode'
import { inspect, original, safePath, type Asset, type Reference } from './inspect'
import { needProbe, ProbeError, verify } from './marker'
import { report, type MediaReport, type MediaRun } from './report'
import { edge, imageRecipe, limit, MiB, profiles, sharp, type Tools, videoRecipe } from './spec'

export interface MediaFlags { 'force-compress'?: boolean; 'require-prebuilt'?: boolean }
export interface Cached extends Omit<Prepared, 'data'> { url: string; after_bytes: number; verified: boolean }
export type Cache = Record<string, Record<string, Cached>>
export interface Job {
  file: Asset; row: MediaReport; key: string; cached?: Cached; keep: boolean
  sourceStream?: string; currentStream?: string
}
export interface Group { dir: string; target: string; refs: (Reference & { root?: string })[] }
export const sidecar = '.d4u-media.json'
export type Sources = Record<string, { source: string; output: string }>
const identical = 'Cover and detail videos have identical contents'

export function validUrl(file: Asset, url: string) {
  const video = !!file.slot
  return !!(video ? storefrontProductVideoUrl(url) : storefrontHttpsUrl(url)) &&
    (file.domain === 'catalog' || (contentMediaUrl(url) && isContentVideo(url) === video))
}

function readOptional<T>(dir: string, name: string): Record<string,T> {
  const path = safePath(dir, name)
  return existsSync(path) ? readJson(path) : {}
}

export function sources(dir: string): Sources {
  const data = readOptional<Sources[string]>(dir, sidecar)
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
    Object.entries(data).some(([key,v]) => !v || Object.keys(v).length !== 2 ||
      ![key,v.source,v.output].every(h => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h))))
    throw new Error('Invalid private stream hashes: ' + sidecar)
  return data
}

async function decide(file: Asset, handle: string, tools: Tools, flags: MediaFlags, offline: boolean,
  entries: Record<string, Cached>): Promise<Job> {
  const force = !!flags['force-compress']
  const { slot, domain, type, marked } = file
  const row = report(handle, file.name, 'encoded', force ? 'Forced compression' : 'Unmarked original', file)
  if (!slot && type !== 'image/gif' && !tools.sharp)
    throw new Error('Cannot load sharp. Reinstall d4u with d4u upgrade --force before uploading.')
  if (type === 'image/webp') {
    const info = await sharp()(file.path).metadata()
    if ((info.pages ?? 1) > 1 || info.loop !== undefined || info.delay)
      throw new Error('Animated WebP is not supported. Supply a static image or GIF.')
  }
  const recipe = slot ? videoRecipe(profiles[slot]) : imageRecipe(edge(file))
  let spec = 'encode:v4:' + (slot ?? 'image') + ':' + recipe + ':' + extname(file.name).toLowerCase()
  if (type === 'image/gif') {
    row.decision = 'gif_passthrough'
    row.reason = 'GIF passthrough'
    spec = 'raw'
  } else if (!force && marked) {
    if (slot && !tools.ffprobe) throw new Error(needProbe)
    try {
      if (type === 'video/quicktime') throw new Error('Expected .mp4 extension')
      if (file.size > limit(file)) throw new Error('Exceeds target ' + limit(file) / MiB + ' MiB')
      row.reason = await verify(original(file), file)
      row.verified = true
      row.decision = 'prebuilt_reused'
      spec = 'prebuilt:v1:' + (slot ?? 'image') + ':' + recipe
    } catch (error) {
      row.reason = (error as Error).message
      if (error instanceof ProbeError) throw error
    }
  }
  if (row.decision === 'encoded' && flags['require-prebuilt'])
    throw new Error('--require-prebuilt: ' + row.reason)
  const keep = domain === 'catalog' && !offline && !force && !marked
  const keyFor = (value: string) => domain + ':' + value + ':' + file.hash
  const hit = (value: string) => {
    const item = entries[keyFor(value)]
    if (!force && item && typeof item.url === 'string' && validUrl(file, item.url) &&
      Number.isSafeInteger(item.after_bytes) && item.after_bytes > 0 && item.after_bytes <= limit(file) &&
      (!row.verified || (item.verified && item.after_bytes === file.size && item.type === type))) return item
  }
  let cached = hit(spec)
  if (!cached && row.decision === 'encoded' && slot) {
    if (!tools.ffmpeg) {
      const pass = profiles[slot].pass
      if (offline || marked || force || !pass || type !== 'video/mp4' || file.size > pass)
        throw new Error('ffmpeg required. Install ffmpeg (macOS: brew install ffmpeg / Windows: winget install Gyan.FFmpeg)' +
          (pass && !offline && !force && !marked ? ' or supply a ' + slot + ' .mp4 up to ' + pass / MiB + ' MiB.' : ''))
      row.decision = 'legacy_passthrough'
      row.reason = 'MP4 passthrough, no ffmpeg'
      spec = 'raw:' + slot
      cached = hit(spec)
    } else if (!tools.ffprobe) throw new Error(needProbe)
  }
  if (cached) {
    row.decision = 'url_cache_hit'
    row.cached = true
    row.verified = cached.verified ?? false
    row.content_type = cached.type
    row.after_bytes = cached.after_bytes
    row.reason = 'URL cache hit. ' + row.reason
  } else if (row.decision !== 'encoded') row.after_bytes = file.size
  row.action = cached?.action ?? row.decision
  return { file, row, key: keyFor(spec), keep, cached }
}

function intersects(a: (string | undefined)[], b: (string | undefined)[]) {
  return a.some(value => value && b.includes(value))
}

async function checkPair(jobs: Job[], tools: Tools) {
  if (jobs.length !== 2) return
  const [a,b] = jobs
  if (a.file.hash === b.file.hash) throw new Error(identical)
  for (const job of jobs) {
    if (tools.ffmpeg) job.currentStream = await streamHash(job.file.path)
    else if (!job.currentStream && !job.cached?.outputStream && job.file.marked)
      throw new Error('Need ffmpeg for stream-copy comparison or include ' + sidecar + ' with both product videos')
  }
  const hashes = (j: Job) => [j.sourceStream, j.currentStream, j.cached?.streamHash, j.cached?.outputStream]
  if (intersects(hashes(a), hashes(b))) throw new Error(identical)
}

export function checkPrepared([a,b]: Omit<Prepared,'data'>[]) {
  if (!a || !b) return
  const values = (p: Omit<Prepared,'data'>) => [p.videoHash, p.transcodedHash, p.streamHash, p.outputStream]
  if (intersects(values(a), values(b))) throw new Error(identical)
}

// Plan every directory before the first PUT or batch receipt. Retain no media buffers here.
export async function preflight<T extends Group>(domain: CliDomain, groups: T[], tools: Tools,
  flags: MediaFlags, run: MediaRun, options: { offline?: boolean; apiUrl?: string; loose?: boolean } = {}) {
  const errors: string[] = []
  const planned = []
  for (const group of groups) {
    const { dir, target, refs } = group
    const cacheFile = safePath(dir, '.d4u-upload-cache.json')
    const cache = options.apiUrl ? readOptional<Cache[string]>(dir, '.d4u-upload-cache.json') : {}
    const entries = options.apiUrl ? cache[options.apiUrl] ??= {} : {}
    const jobs: Job[] = []
    const seen = new Map<string, Job>()
    // Loose files can come from independent pre-compression runs in different folders.
    const indexes = new Map<string, Sources>()
    function sourceFor(folder: string, hash: string) {
      if (!indexes.has(folder)) indexes.set(folder, sources(folder))
      return indexes.get(folder)![hash]
    }
    for (const ref of refs) {
      if (ref.remote) continue
      try {
        const file = inspect(ref.root ?? dir, ref, domain)
        const job = await decide(file, target, tools, flags, !!options.offline, entries)
        const stream = domain === 'catalog' && file.slot && file.marked &&
          (sourceFor(ref.root ?? dir, file.hash) ?? sourceFor(dirname(file.path), file.hash))
        if (stream) {
          job.sourceStream = stream.source
          job.currentStream = stream.output
        }
        jobs.push(job)
        if (options.offline || !seen.has(job.key)) run.media.push(job.row)
        if (!seen.has(job.key)) seen.set(job.key, job)
      } catch (error) {
        const reason = (error as Error).message
        errors.push(target + ' / ' + ref.name + ': ' + reason)
        run.media.push(report(target, ref.name, 'failed', reason))
      }
    }
    for (const ref of refs) if (ref.remote) run.media.push(report(target, ref.name, 'remote', 'Existing remote URL'))
    if (domain === 'catalog' && !options.loose) {
      const videos = jobs.filter(j => j.file.slot)
      try {
        await checkPair(videos, tools)
      } catch (error) {
        const reason = (error as Error).message
        errors.push(target + ' / ' + videos.map(j => j.file.name).join(', ') + ': ' + reason)
        for (const { row } of videos) Object.assign(row, { decision: 'failed', reason })
      }
    }
    planned.push({ ...group, jobs, unique: [...seen.values()], cache, cacheFile, entries })
  }
  if (errors.length) throw new Error(errors.join('\n'))
  return planned
}

export async function prepare(job: Job, run: MediaRun): Promise<Prepared> {
  const { row, file } = job
  try {
    const prepared = row.decision === 'encoded' ? await encode(file, job.keep, run) :
      passthrough(file, row.verified ? 'verified prebuilt' : row.reason)
    Object.assign(prepared,await outputDimensions(prepared.data))
    if (prepared.action.startsWith('kept ')) {
      row.decision = 'legacy_passthrough'
      row.reason = prepared.action
    } else if (row.decision === 'encoded') row.verified = true
    if (file.slot) {
      prepared.outputStream = prepared.streamHash ? undefined : job.currentStream
      prepared.streamHash = job.sourceStream ?? prepared.streamHash ?? job.currentStream
    }
    Object.assign(row, { content_type: prepared.type, action: prepared.action, after_bytes: prepared.data.length })
    return prepared
  } catch (error) {
    Object.assign(row, { decision: 'failed', reason: (error as Error).message })
    throw error
  }
}
