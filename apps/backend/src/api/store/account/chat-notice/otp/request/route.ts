import { accountEndpoint, limitAccountIp } from '../../../../../../lib/account-http'
import { accountInput } from '../../../../../../shared/contracts/account'

export const AUTHENTICATE = false
export const POST = accountEndpoint(async (s,r)=>{
  const ip = await limitAccountIp(r,'request')
  const email = await s.noticeLoginEmail((r.body as {token?:unknown})?.token)
  return s.requestOtp(accountInput.requestOtp({email,purpose:'login'}),ip)
})
