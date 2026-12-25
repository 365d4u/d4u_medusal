import { generateJwtToken } from '@medusajs/framework/utils'
import { liveChatClaims, type ChatSessionResponse } from '../../shared/contracts/live-chat'
import type { AccountDatabase } from './database'
import { liveChatOwner } from './chat-owner'
import { AccountError } from './errors'

export async function issueChatSession(db:AccountDatabase, actor:{id:string;email:string;name:string},
  flow:(email:string)=>Promise<string|null>):Promise<ChatSessionResponse> {
  const secret = process.env.LIVE_CHAT_JWT_SECRET
  const base = process.env.LIVE_CHAT_API_BASE_URL
  if (!secret && !base) return {enabled:false,token:null,expires_at:null,chat_api_base_url:null}
  if (!secret || Buffer.byteLength(secret)<32 || !base || !URL.canParse(base)) throw new AccountError(503,'CHAT_UNAVAILABLE')
  const url = new URL(base)
  if (url.username || url.password || url.search || url.hash || (url.protocol!=='https:' &&
      !(url.protocol==='http:' && ['127.0.0.1','localhost'].includes(url.hostname))))
    throw new AccountError(503,'CHAT_UNAVAILABLE')
  const owner = await liveChatOwner(db,actor,flow)
  if (!owner || !await owner.current()) throw new AccountError(409,'CHAT_ACCOUNT_CONFLICT')
  const iat = Math.floor(Date.now()/1000)
  const {exp,...claims} = liveChatClaims.parse({
    sub:actor.id,flow_crm_id:owner.crm_id,cus_code:owner.cus_code,display_name:actor.name || 'Customer',
    verified_email:actor.email,iat,exp:iat+600,
  })
  return {enabled:true,token:generateJwtToken(claims,{secret,expiresIn:exp-iat,jwtOptions:{algorithm:'HS256'}}),
    expires_at:new Date(exp*1000).toISOString(),chat_api_base_url:base.replace(/\/$/,'')}
}
