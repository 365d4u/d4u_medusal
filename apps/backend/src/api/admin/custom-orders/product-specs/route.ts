import { endpoint } from '../../../../lib/customization-http'
import { listProductSpecsByProductIds } from '../../../../modules/customization/product-specs'
import { CustomizationError } from '../../../../modules/customization/store'

export const AUTHENTICATE = false

export const GET = endpoint('staff', async ({reader}, {body}) => {
  const ids = typeof body.product_ids === 'string' ? body.product_ids.split(',').map(id=>id.trim()) : []
  if (!ids.length || ids.length > 100 || ids.some(id=>!id || id.length > 255 || id.includes('\0')))
    throw new CustomizationError(400, 'INVALID_INPUT', 'Provide 1 to 100 comma-separated product_ids')
  return { specs: Object.fromEntries(await listProductSpecsByProductIds(reader, ids)) }
})
