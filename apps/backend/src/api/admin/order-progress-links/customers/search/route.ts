import { endpoint } from '../../../../../lib/customization-http'
import { CustomizationError } from '../../../../../modules/customization/store'
import { searchProgressCustomers } from '../../../../../modules/customer-account/order-progress'

export const AUTHENTICATE = false
export const GET = endpoint('staff',(rt,{body})=>{
  if (typeof body.q!=='string' || !body.q.trim() || body.q.length>256)
    throw new CustomizationError(400,'INVALID_SEARCH','Enter an email, CRM ID, CUS ID or order number')
  return rt.reader.snapshot(db=>searchProgressCustomers(db,body.q.trim()))
})
