import { createHash } from 'node:crypto'
import { AccountError } from '../../../../../../modules/customer-account/errors'
import { accountActor, accountEndpoint } from '../../../../../../lib/account-http'
import { accountIp, requestLimiter } from '../../../../../../lib/account-rate-limit'

export const AUTHENTICATE = false
const limit = requestLimiter()
export const POST = accountEndpoint(async (service,req)=>{
  if (!req.is('application/json') || !req.body || typeof req.body!=='object' || Array.isArray(req.body) || Object.keys(req.body).length)
    throw new AccountError(400,'INVALID_INPUT')
  const token = req.params.token
  const id = createHash('sha256').update(token).digest('hex')
  await limit([['notice-ip:'+accountIp(req),60],['notice-link:'+id,12]])
  return service.guestSession(token,req.auth_context?.actor_id ? accountActor(req) : undefined)
})
