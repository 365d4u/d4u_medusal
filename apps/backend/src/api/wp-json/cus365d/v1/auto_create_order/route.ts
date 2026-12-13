import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'

export async function POST(_req: MedusaRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control','no-store')
  return res.status(410).json({
    code:'LEGACY_WOO_RETIRED',
    message:'Legacy WooCommerce order creation endpoint is retired.',
  })
}
