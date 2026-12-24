import { conflict } from '../../../../../modules/customization/store'
import { customOrderMutation } from '../../../../../lib/customization-http'
import { reviseCustomQuote } from '../../../../../workflows/customization/orders'

export const AUTHENTICATE = false


export const POST = customOrderMutation((rt,command)=>{
  if (command.body.customer_acknowledged && !String(command.body.crm_message_ref ?? '').trim())
    conflict('A customer confirmation reference is required')
  return reviseCustomQuote(rt,command)
})
