import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { Modules } from '@medusajs/framework/utils'
import { randomUUID } from 'node:crypto'
import { reviewMediaType } from '../../../lib/cos-media'
import { feedbackActor, feedbackCustomer } from '../../../lib/feedback-access'
import { allowReviewMediaRelay } from '../../../lib/media-storage'

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  if (!allowReviewMediaRelay()) {
    if (!feedbackCustomer(req, res)) return
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    return res.status(410).json({
      code: 'DIRECT_UPLOAD_REQUIRED',
      message: 'Use /store/review-media-upload/prepare for images or /store/review-video-upload for videos.',
    })
  }

  if (!await feedbackActor(req, res, 'media')) return
  const data = req.body as Buffer
  const format = reviewMediaType(data)
  if (!format) {
    return res.status(400).json({ message: 'Supported formats: JPG, PNG, WebP, GIF and MP4; maximum 10 MB per file.' })
  }
  try {
    const file = await req.scope.resolve(Modules.FILE).createFiles({
      filename: 'review-' + randomUUID() + '.' + format.ext,
      mimeType: format.mimeType,
      content: data.toString('base64'),
      access: 'public',
    })
    res.json({ url: file.url, type: format.type })
  } catch {
    res.status(502).json({ message: 'Media upload failed. Please try again.' })
  }
}
