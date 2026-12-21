import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { ContactChannelsError, readPublicContactChannels } from '../../../lib/contact-channels'

export async function GET(_req: MedusaRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control', 'no-store')
  try {
    return res.json(await readPublicContactChannels())
  } catch (error) {
    if (error instanceof ContactChannelsError)
      return res.status(error.status).json({ code: error.code })
    throw error
  }
}
