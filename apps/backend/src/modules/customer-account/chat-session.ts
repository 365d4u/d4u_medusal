import { z } from 'zod'
import { generateJwtToken } from '@medusajs/framework/utils'
import { liveChatClaims, type ChatSessionResponse } from '../../shared/contracts/live-chat'
import { accountEmail, AccountInputError } from '../../shared/contracts/account'
import type { AccountDatabase } from './database'
import { resolveLocalChatOwner } from './chat-owner'
import { AccountError } from './errors'

// Display only. Never use the login address to resolve ownership or grant history.
function displayEmail(value:unknown) {
  try { return accountEmail(value) }
  catch (error) {
    if (error instanceof AccountInputError) return null
    throw error
  }
}

export async function issueChatSession(db:AccountDatabase, actor:{id:string;email:string|null;name:string;loginEmail?:string|null}):Promise<ChatSessionResponse> {
  const secret = process.env.LIVE_CHAT_JWT_SECRET
  const base = process.env.LIVE_CHAT_API_BASE_URL
  if (!secret && !base) return {enabled:false,token:null,expires_at:null,chat_api_base_url:null}
  if (!secret || Buffer.byteLength(secret)<32 || !base || !URL.canParse(base)) throw new AccountError(503,'CHAT_UNAVAILABLE')
  const url = new URL(base)
  if (url.username || url.password || url.search || url.hash || (url.protocol!=='https:' &&
      !(url.protocol==='http:' && ['127.0.0.1','localhost'].includes(url.hostname))))
    throw new AccountError(503,'CHAT_UNAVAILABLE')
  const email = z.email().safeParse(actor.email)
  const owner = email.success ? await resolveLocalChatOwner(db,{id:actor.id,email:email.data}) : null
  const iat = Math.floor(Date.now()/1000)
  const {exp,...claims} = liveChatClaims.parse({
    sub:actor.id,flow_crm_id:owner?.crm_id ?? null,cus_code:owner?.cus_code ?? null,display_name:actor.name || 'Customer',
    login_email:displayEmail(actor.loginEmail),verified_email:owner ? actor.email : null,allow_crm_history:!!owner,iat,exp:iat+600,
  })
  return {enabled:true,token:generateJwtToken(claims,{secret,expiresIn:exp-iat,jwtOptions:{algorithm:'HS256'}}),
    expires_at:new Date(exp*1000).toISOString(),chat_api_base_url:base.replace(/\/$/,'')}
}
