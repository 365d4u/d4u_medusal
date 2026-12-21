import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { accountActor } from '../../../../../lib/account-http'
import { accounts } from '../../../../../modules/customer-account/account'
import { AccountError } from '../../../../../modules/customer-account/errors'
import { streamChatMedia } from '../../../../../adapters/chat-media'
import { traceChat } from '../../../../../adapters/chat-diagnostics'

export const AUTHENTICATE = false
export async function GET(req:AuthenticatedMedusaRequest,res:MedusaResponse) {
  try {
    await traceChat(req.headers, 'media', async () => {
      const id = accountActor(req)
      const { key } = req.query
      if (Object.keys(req.query).length !== 1 || typeof key !== 'string' || !/^[A-Za-z0-9_-]{32,512}$/.test(key))
        throw new AccountError(400,'INVALID_INPUT')
      const meta = req.auth_context.app_metadata
      const file = await accounts(req.scope).chatMedia(id,meta?.d4u_account_access === true ? meta.d4u_family_id : undefined,key)
      await streamChatMedia(file,req.headers.range,res)
    })
  } catch (err) {
    if (res.headersSent || res.destroyed) { res.destroy(); return }
    const error = err instanceof AccountError ? err : new AccountError(503,'MEDIA_UNAVAILABLE')
    res.status(error.status).json({code:error.code})
  }
}
