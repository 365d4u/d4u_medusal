import type { DirectImageUploadPrepareResponse } from '../../../contracts/src/media-upload'
import type { CatalogCliProductManifest } from '../../../contracts/src/catalog-cli'
import { saveJson, type Api } from '../runtime'
import { checkPrepared, prepare, validUrl, type Job, type Cached, type Cache } from '../media/plan'
import { limit, MiB } from '../media/spec'
import type { Prepared } from '../media/encode'
import type { MediaRun } from '../media/report'

async function upload(api: Api, job: Job, prepared: Prepared, run: MediaRun): Promise<Cached> {
  const { file, row } = job
  const { data, ...info } = prepared
  const { type, filename } = info
  const max = limit(file)
  const prefix = file.domain === 'catalog' ? '' : file.domain + '/'
  if (!data.length || data.length > max) throw new Error(file.name + ': output must be within ' + max / MiB + ' MiB')
  const { upload_url, upload_ticket, headers } = await api.request<DirectImageUploadPrepareResponse>(prefix + 'media/prepare', {
    kind: file.kind, filename, content_type: type, content_length: data.length,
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
  const { url } = await api.request<{ url: string }>(prefix + 'media/complete', { kind: file.kind, upload_ticket })
  if (!validUrl(file, url)) throw new Error('Invalid media URL from API')
  return { ...info, verified: row.verified, url, after_bytes: data.length }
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
  const byName = new Map(jobs.map(job => [job.file.name, entries[job.key].url]))
  return (name: string) => byName.get(name) ?? name
}

export function replaceProductMedia(input: CatalogCliProductManifest, replace: (name: string) => string) {
  return {
    ...input, images: input.images?.map(replace),
    thumbnail: input.thumbnail && replace(input.thumbnail),
    catalog_cover_video: input.catalog_cover_video && replace(input.catalog_cover_video),
    video: input.video && replace(input.video),
  }
}
