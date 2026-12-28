import { endpoint } from '../../../../lib/customization-http'
import { CustomizationError } from '../../../../modules/customization/store'
import { progressCustomerOrders } from '../../../../modules/customer-account/progress-read'

export const AUTHENTICATE = false
export const GET = endpoint('staff',(rt,{body})=>{
  const no=typeof body.customer_no==='string' && body.customer_no.trim().toUpperCase()
  if (!no || !/^(?:CUS[A-Z0-9_-]+|WEB_[A-F0-9]+)$/.test(no))
    throw new CustomizationError(400,'INVALID_CUSTOMER','Select a customer number')
  return rt.reader.snapshot(db=>progressCustomerOrders(db,no))
})
