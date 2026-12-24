import { z } from '@medusajs/framework/zod'
import { endpoint } from '../../../lib/customization-http'
import { CustomizationError, staff } from '../../../modules/customization/store'
import { issueProgressLink, listProgressLinks, progressInput } from '../../../modules/customer-account/order-progress'

export const AUTHENTICATE = false
const filters=z.object({
  customer_no:z.string().trim().toUpperCase().regex(/^CUS[A-Z0-9_-]+$/).max(128).optional(),
  status:z.enum(['active','revoked','expired','all']).optional(),
  q:z.string().trim().max(256).optional(),
})
export const GET = endpoint('staff',(rt,{body})=>{
  const limit=Number(body.limit ?? 20), offset=Number(body.offset ?? 0)
  if (!Number.isInteger(limit) || limit<1 || limit>100 || !Number.isSafeInteger(offset) || offset<0)
    throw new CustomizationError(400,'INVALID_PAGE','Invalid limit or offset')
  const parsed=filters.safeParse(body)
  if (!parsed.success) throw new CustomizationError(400,'INVALID_REQUEST','Check customer and status filters')
  return rt.reader.snapshot(db=>listProgressLinks(db,limit,offset,parsed.data))
})
export const POST = endpoint('staff',(rt,{body,actor})=>{
  const parsed=progressInput.safeParse({...body,created_by:staff(actor).id})
  if (!parsed.success) throw new CustomizationError(400,'INVALID_REQUEST','Select 1–20 products and valid milestone terms')
  return issueProgressLink(rt.reader,parsed.data,input=>rt.acl.resolveOrEnsureCustomer(input),run=>rt.transaction(run))
},201)
