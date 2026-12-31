import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { cliActor } from '../../../../lib/catalog-cli/auth'
import { ContactChannelsError, saveHomepageSettings, websiteVersion } from '../../../../lib/contact-channels'
import { adminSlides } from '../../../../lib/homepage-banners'
import { bad, contentRecord } from '../../../../lib/store-management'

export const AUTHENTICATE = false

function view(page: unknown) {
  return { slides: adminSlides(page), revision: websiteVersion(page), server_now: new Date().toISOString() }
}

export async function GET(_req: MedusaRequest, res: MedusaResponse) {
  return res.json(view(await contentRecord('homepage_settings')))
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = cliActor(req)
  if (!actor) return res.status(401).json({ code: 'UNAUTHORIZED' })
  const body = req.body as { slides?: unknown, revision?: unknown }
  if (!Array.isArray(body?.slides) || typeof body.revision !== 'string' || Object.keys(body).length !== 2)
    throw bad('Provide slides and revision.')
  try {
    return res.json(view(await saveHomepageSettings({ slides: body.slides }, body.revision, actor.user_id)))
  } catch (error) {
    if (error instanceof ContactChannelsError)
      return res.status(error.status).json({ code: error.code, message: error.message, revision: error.revision })
    throw error
  }
}
