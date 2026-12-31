import { z } from 'zod'
import { imageUploadFilenameSlug, validUploadDimensions } from '../../shared/contracts/media-upload'
import { r2FileOptions } from '../media-storage'
import { directImageUpload } from '../r2-media-upload'
import { handleR2VideoUpload } from '../r2-video-upload'
import { cliActor } from './auth'

const media = z.object({
  slot: z.enum(['pc', 'mobile', 'video', 'pc-video', 'mobile-video']),
  kind: z.enum(['image', 'video']),
  width: z.number().optional(),
  height: z.number().optional(),
})
const prepare = media.extend({
  filename: z.string().refine(name => !!imageUploadFilenameSlug(name)),
  content_type: z.string(),
  content_length: z.number().int().positive(),
}).strict()
const complete = media.extend({ upload_ticket: z.string().max(2100) }).strict()

export function bannerMediaRoute(action: 'prepare' | 'complete') {
  return async (req: { body?: unknown }, res: Parameters<typeof directImageUpload>[1]) => {
    const actor = cliActor(req)
    if (!actor) return res.status(401).json({ code: 'UNAUTHORIZED' })
    const input = (action === 'prepare' ? prepare : complete).safeParse(req.body)
    if (!input.success || !validUploadDimensions(input.data) ||
        input.data.slot.endsWith('video') !== (input.data.kind === 'video') ||
        (input.data.kind === 'video' && 'content_type' in input.data && input.data.content_type !== 'video/mp4'))
      return res.status(400).json({ code: 'INVALID_BANNER_MEDIA', message: 'Invalid banner slot or file metadata.' })

    const { slot, kind, ...data } = input.data
    // Keep the admin staging and public filename contracts. Isolate receipts by environment,
    // slot and CLI principal, including when two environments share a signing secret.
    let owner: string
    try {
      const { bucket, prefix } = r2FileOptions().publicFiles
      if (!process.env.COOKIE_SECRET?.trim()) throw new Error('Missing upload signing key')
      owner = ['banner-cli', bucket, prefix, slot, actor.user_id].join(':')
    } catch {
      return res.status(503).json({ code: 'UPLOAD_UNAVAILABLE', message: 'Banner uploads are currently unavailable.' })
    }
    if (kind === 'image') {
      // A settings editor cannot select another domain's public filename prefix.
      if ('filename' in data) data.filename = 'banner-' + slot
      return directImageUpload(data, res, { scope: 'admin-product', actor_id: owner }, action)
    }
    const video = 'upload_ticket' in data
      ? { action, receipt: data.upload_ticket, width: data.width, height: data.height }
      : { action, bytes: data.content_length }
    return handleR2VideoUpload(video, { kind: 'admin', actorId: owner }, res, 'catalog')
  }
}
