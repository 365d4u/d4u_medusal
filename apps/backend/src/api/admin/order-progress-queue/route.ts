import { z } from '@medusajs/framework/zod'
import { endpoint } from '../../../lib/customization-http'
import { CustomizationError } from '../../../modules/customization/store'
import { listProgressQueue } from '../../../modules/customer-account/progress-queue-read'
import { orderProgressFocusStages } from '../../../shared/contracts'

export const AUTHENTICATE = false
const query=z.object({
  status:z.enum(['pending','notified','confirmed','all']).optional(),
  bucket:z.enum(['all',...orderProgressFocusStages]).optional(),
  q:z.string().trim().max(256).optional(),
  limit:z.coerce.number().int().min(1).max(100).optional(),
  offset:z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
}).strict()

export const GET=endpoint('staff',(rt,{body})=>{
  const parsed=query.safeParse(body)
  if (!parsed.success) throw new CustomizationError(400,'INVALID_REQUEST','Check filters and pagination')
  return rt.reader.snapshot(db=>listProgressQueue(db,parsed.data))
})
