import { accountEndpoint, limitAccountIp } from '../../../../../../lib/account-http'
import { accountInput } from '../../../../../../shared/contracts/account'
import { trackingClient } from '../../../../../../lib/tracking/client'

export const AUTHENTICATE = false
export const POST = accountEndpoint(async (s,r)=>{
  await limitAccountIp(r,'verify')
  const body = r.body as {token?:unknown;code?:unknown;device_id?:unknown}
  const email = await s.noticeLoginEmail(body?.token)
  return s.verifyOtp(accountInput.verifyOtp({email,code:body.code,
    ...(body.device_id===undefined ? {} : {device_id:body.device_id})}),trackingClient(r))
})
