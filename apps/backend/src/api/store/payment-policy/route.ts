import type {MedusaRequest,MedusaResponse} from '@medusajs/framework/http'
import { paymentPolicySnapshot } from '../../../lib/custom-payment-policy'
export async function GET(_req: MedusaRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control','no-store')
  const { settings, card } = await paymentPolicySnapshot()
  res.json({ ...settings, ocean_embedded: card.ocean_embedded })
}
