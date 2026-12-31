import { basename, dirname } from 'node:path'
import {
  ADMIN_IMAGE_MAX_EDGE_PX, displayDimensions, isImageUploadSize, type DirectImageUploadPrepareResponse,
} from '../../../contracts/src/media-upload'
import type { Api } from '../runtime'
import { encode, outputDimensions } from './encode'
import { inputPath, inspect, original, type Asset } from './inspect'
import { MediaRun } from './report'
import { mediaTools, quality, sharp } from './spec'

export const bannerSlots = {
  pc: 'pc-image', mobile: 'mobile-image', video: 'video', 'pc-video': 'pc-video', 'mobile-video': 'mobile-video',
} as const
export type BannerSlot = keyof typeof bannerSlots

async function image(file: Asset, edge: number, noCompress: boolean) {
  if ((noCompress || file.type === 'image/gif') && !isImageUploadSize(file.size)) throw new Error('Image exceeds 10 MiB')
  const data = original(file)
  if (file.type === 'image/gif') return { data, type: file.type, strategy: 'gif_passthrough',
    dimensions: await outputDimensions(data) }
  const source = sharp()(data)
  const info = await source.metadata()
  if (!noCompress && ((info.pages ?? 1) > 1 || info.delay))
    throw new Error('Use --no-compress to preserve an animated WebP, or supply a GIF.')
  if (!noCompress) {
    const encoded = await source.rotate()
      .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
      .webp({ quality }).toBuffer({ resolveWithObject: true })
    // Match the admin's no-bloat rule even when the resize changed the dimensions.
    if (!isImageUploadSize(data.length) || encoded.data.length < data.length) {
      if (!isImageUploadSize(encoded.data.length)) throw new Error('Processed image exceeds 10 MiB')
      const { width, height } = encoded.info
      return { data: encoded.data, type: 'image/webp', strategy: 'webp_compressed', dimensions: { width, height } }
    }
  }
  return { data, type: file.type, strategy: 'original_kept', dimensions: info.autoOrient }
}

async function video(file: Asset) {
  const tools = mediaTools()
  if (!tools.ffmpeg) throw new Error('Banner video requires ffmpeg. Install ffmpeg or set D4U_FFMPEG_PATH.')
  if (!tools.ffprobe) throw new Error('Banner video requires ffprobe. Install ffprobe or set D4U_FFPROBE_PATH.')
  const { data, type } = await encode(file, false, new MediaRun())
  return { data, type, strategy: 'mp4_transcoded', dimensions: await outputDimensions(data) }
}

export async function prepareBannerFile(slot: BannerSlot, path: string, noCompress: boolean) {
  const input = inputPath(path)
  const isVideo = slot.endsWith('video')
  const file = inspect(dirname(input), { name: basename(input), slot: isVideo ? 'detail' : undefined }, 'catalog')
  const { data, type, strategy, dimensions } = isVideo ? await video(file)
    : await image(file, slot === 'mobile' ? 1200 : ADMIN_IMAGE_MAX_EDGE_PX, noCompress)
  const extension = type === 'image/jpeg' ? 'jpg' : type.split('/')[1]
  return { data, info: {
    slot, kind: file.kind, name: file.name, strategy, before_bytes: file.size, after_bytes: data.length,
    content_type: type, filename: 'banner-' + slot + '.' + extension, ...dimensions,
  } }
}

type BannerFile = Awaited<ReturnType<typeof prepareBannerFile>>
export type BannerMedia = BannerFile['info'] & { url: string }

// Only the existing admin path-style R2 PUT contract is accepted. Never send IAM headers to storage.
function destination(signed: DirectImageUploadPrepareResponse, info: BannerFile['info']) {
  const headers = Object.entries(signed.headers ?? {})
  const match = /^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com\/[a-z0-9-]+\/((?:test_)?c365\/medusa\/)(pending-media\/admin-product-|pending-video\/video-)[\w-]+(\.\w+)\?/.exec(signed.upload_url)
  if (!match || signed.method !== 'PUT' || !signed.upload_ticket || signed.upload_url.includes('#') ||
      match[2] !== (info.kind === 'image' ? 'pending-media/admin-product-' : 'pending-video/video-') ||
      !info.filename.endsWith(match[3]) || headers.length !== 1 || headers[0][0].toLowerCase() !== 'content-type' ||
      headers[0][1] !== info.content_type) throw new Error('Invalid R2 upload destination')
  const url = new URL(signed.upload_url)
  if (!url.searchParams.get('X-Amz-Signature') ||
      url.searchParams.get('X-Amz-SignedHeaders') !== 'content-length;content-type;host')
    throw new Error('Expected a presigned R2 PUT')
  return { url, origin: 'https://img.3654u.top/' + match[1], extension: match[3] }
}

export async function uploadBannerFiles(client: Api, files: BannerFile[]) {
  const media: BannerMedia[] = []
  for (const { data, info } of files) {
    const { kind, slot, filename, content_type, width, height } = info
    const binding = { kind, slot, ...displayDimensions(width, height) }
    const signed = await client.request<DirectImageUploadPrepareResponse>('banners/media/prepare', {
      ...binding, filename, content_type, content_length: data.length,
    })
    const target = destination(signed, info)
    const result = await fetch(target.url, {
      method: 'PUT', headers: { 'Content-Type': content_type }, body: new Uint8Array(data),
      redirect: 'error', signal: AbortSignal.any([client.signal, AbortSignal.timeout(280_000)]),
    })
    if (!result.ok) throw new Error('Direct PUT failed for ' + slot + ' (HTTP ' + result.status + ')')
    const { url } = await client.request<{ url: string }>('banners/media/complete', {
      ...binding, upload_ticket: signed.upload_ticket,
    })
    if (typeof url !== 'string' || !url.startsWith(target.origin) || !url.endsWith(target.extension) ||
        !/^[\w-]+\.\w+$/.test(url.slice(target.origin.length))) throw new Error('Invalid published banner URL')
    media.push({ ...info, url })
  }
  return media
}
