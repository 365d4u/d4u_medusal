import { accountActor, accountEndpoint } from '../../../../lib/account-http'
import { parseChatQuery } from '../../../../adapters/chat-history'
import { traceChat } from '../../../../adapters/chat-diagnostics'

export const AUTHENTICATE = false
export const GET = accountEndpoint((service, req) =>
  traceChat(req.headers, req.query.earlier ? 'earlier' : req.query.thread ? 'thread' : 'list', async () => {
    const id = accountActor(req)
    const meta = req.auth_context.app_metadata
    return service.chats(id, meta?.d4u_account_access === true ? meta.d4u_family_id : undefined, parseChatQuery(req.query))
  }))
