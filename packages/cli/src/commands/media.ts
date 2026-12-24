import { displayDimensions, type UploadDimensions, type DirectImageUploadPrepareResponse } from '../../../contracts/src/media-upload'
import type { CatalogCliProductManifest, CatalogCliUpsertResult } from '../../../contracts/src/catalog-cli'
import { saveJson, type Api } from '../runtime'
import { checkPrepared, prepare, validUrl, type Job, type Cached, type Cache } from '../media/plan'
import { limit, MiB } from '../media/spec'
import { original } from '../media/inspect'
import { encode, outputDimensions, type Prepared } from '../media/encode'
import type { MediaRun } from '../media/report'

async function upload(api: Api, job: Job, prepared: Prepared, run: MediaRun): Promise<Cached> {
  const { file, row } = job
  const { data, ...info } = prepared
  const { type, filename } = info
  const dimensions = displayDimensions(info.width,info.height)
  const max = limit(file)
  const prefix = file.domain === 'catalog' ? '' : file.domain + '/'
  if (!data.length || data.length > max) throw new Error(file.name + ': output must be within ' + max / MiB + ' MiB')
  const { upload_url, upload_ticket, headers } = await api.request<DirectImageUploadPrepareResponse>(prefix + 'media/prepare', {
    kind: file.kind, filename, content_type: type, content_length: data.length, ...dimensions,
  })
  const destination = new URL(upload_url)
  if (destination.protocol !== 'https:' && !(destination.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(destination.hostname)))
    throw new Error('Expected a secure PUT URL')
  // Use a separate request, never the authenticated catalog client.
  run.puts++
  const result = await fetch(destination, { method: 'PUT', headers, body: new Uint8Array(data),
    redirect: 'error', signal: AbortSignal.any([api.signal, AbortSignal.timeout(280_000)]) })
  if (!result.ok) throw new Error('Direct PUT failed for ' + file.name + ' (HTTP ' + result.status + ')')
  row.uploaded = true
  const { url,width,height } = await api.request<{ url: string } & UploadDimensions>(prefix + 'media/complete',
    { kind: file.kind, upload_ticket, ...dimensions })
  if (!validUrl(file, url)) throw new Error('Invalid media URL from API')
  return { ...info, ...displayDimensions(width,height), verified: row.verified, url, after_bytes: data.length }
}

interface UploadGroup {
  jobs: Job[]
  unique: Job[]
  cache: Cache
  cacheFile: string
  entries: Record<string, Cached>
}
export async function uploadAssets(api: Api, { jobs, unique, cache, cacheFile, entries }: UploadGroup,
  concurrency: number, run: MediaRun) {
  // Upgrade old cache rows without another PUT. A compressed source may have
  // different geometry, so re-create that output locally before trusting it.
  for (const {file,cached,keep} of unique) {
    if (!cached || displayDimensions(cached.width,cached.height)) continue
    const encoded = cached.action === 'compressed' || cached.action?.startsWith('transcoded ')
    // An older encoded hit may outlive its ffmpeg installation. In that case
    // let the backend inspect the immutable CDN object during upsert.
    const data = encoded ? (await encode(file,keep,run).catch(()=>null))?.data : original(file)
    const dimensions = data && data.length === cached.after_bytes ? await outputDimensions(data) : null
    if (dimensions) {
      Object.assign(cached,dimensions)
      saveJson(cacheFile,cache)
    }
  }
  const queue = unique.filter(job => !job.cached)
  const prepared = new Map<string, Prepared>()
  const videos = unique.filter(j => j.file.domain === 'catalog' && j.file.slot)
  for (const job of videos) {
    if (!job.cached) prepared.set(job.key, await prepare(job, run))
  }
  checkPrepared(videos.map(j => j.cached ?? prepared.get(j.key)!))
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    let job
    while (!api.signal.aborted && (job = queue.shift())) {
      try {
        const data = prepared.get(job.key) ?? await prepare(job, run)
        entries[job.key] = await upload(api, job, data, run)
        saveJson(cacheFile, cache)
      } catch (error) {
        Object.assign(job.row, { decision: 'failed', reason: (error as Error).message })
        throw error
      }
    }
  })
  const results = await Promise.allSettled(workers)
  api.signal.throwIfAborted()
  for (const result of results) if (result.status === 'rejected') throw result.reason
  const byName = new Map(jobs.map(job => [job.file.name, entries[job.key]]))
  return Object.assign((name: string) => byName.get(name)?.url ?? name, {
    size(name?: string | null) {
      const row = name && byName.get(name)
      return row ? displayDimensions(row.width,row.height) : null
    },
  })
}

export function replaceProductMedia(input: CatalogCliProductManifest, replace: (name: string) => string) {
  return {
    ...input, images: input.images?.map(replace),
    gallery_images:input.gallery_images?.map(item=>({...item,url:replace(item.url)})),
    thumbnail: input.thumbnail && replace(input.thumbnail),
    catalog_cover_video: input.catalog_cover_video && replace(input.catalog_cover_video),
    video: input.video && replace(input.video),
  }
}

export function uploadedProductMedia(input: CatalogCliProductManifest, replace: Awaited<ReturnType<typeof uploadAssets>>) {
  const result = replaceProductMedia(input,replace)
  const primary = input.thumbnail === undefined ? input.images?.[0] : input.thumbnail
  const image = replace.size(primary), cover = replace.size(input.catalog_cover_video), detail = replace.size(input.video)
  const gallery = new Map(result.gallery_images?.map(item=>[item.url,item]))
  for (const name of [...(input.images ?? []),...(input.gallery_images ?? []).map(item=>item.url)]) {
    const size = replace.size(name)
    const url = replace(name)
    if (size) gallery.set(url,{url,...size})
  }
  return {
    ...result,
    ...(image && {image_width:image.width,image_height:image.height}),
    ...(cover && {cover_video_width:cover.width,cover_video_height:cover.height}),
    ...(detail && {detail_video_width:detail.width,detail_video_height:detail.height}),
    ...(gallery.size && {gallery_images:[...gallery.values()]}),
  }
}

export function cacheProductDimensions(group:UploadGroup, input:CatalogCliProductManifest, result:CatalogCliUpsertResult) {
  const byUrl = new Map(result.gallery_images?.map(item=>[item.url,displayDimensions(item.width,item.height)]))
  const main = input.thumbnail === undefined ? input.images?.[0] : input.thumbnail
  if (main) byUrl.set(main,displayDimensions(result.image_width,result.image_height))
  if (input.video) byUrl.set(input.video,displayDimensions(result.detail_video_width,result.detail_video_height))
  if (input.catalog_cover_video) byUrl.set(input.catalog_cover_video,displayDimensions(result.cover_video_width,result.cover_video_height))
  let changed = false
  for (const job of group.unique) {
    const entry = group.entries[job.key]
    const size = byUrl.get(entry.url)
    if (!size || displayDimensions(entry.width,entry.height)) continue
    Object.assign(entry,size)
    changed = true
  }
  if (changed) saveJson(group.cacheFile,group.cache)
}
