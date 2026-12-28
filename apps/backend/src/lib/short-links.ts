import { revokeProgressNotice } from '../modules/customer-account/progress-queue'
import { z } from '@medusajs/framework/zod'
import { CustomizationError, type CustomizationRuntime } from '../modules/customization/store'
import { sha256 } from '../modules/payment-shared/security'
import { shortLinkCode, shortLinkNamespaces, shortLinkStatuses, type AdminShortLinkCreateResponse,
  type AdminShortLinkListResponse, type AdminShortLinkRevokeResponse } from '../shared/contracts'

export function checkedOrigin(value: string, internal = false) {
  const url = new URL(value)
  const local = internal && url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)
  if ((!local && url.protocol !== 'https:') || url.href !== url.origin + '/') throw new Error('Invalid origin')
  return url.origin
}

export async function shortLinkRequest<T>(path:string, body?:unknown):Promise<T> {
  const api=process.env.SHORTLINK_API_URL?.trim(), secret=process.env.SHORTLINK_API_TOKEN?.trim()
  if (!api || !secret) throw new CustomizationError(503,'SHORTLINK_NOT_CONFIGURED','Short link service unavailable')
  try {
    const response=await fetch(checkedOrigin(api,true)+'/api/links'+path,{
      method:body===undefined?'GET':'POST',redirect:'error',signal:AbortSignal.timeout(5000),
      headers:{'Content-Type':'application/json','X-Shortlink-Api-Token':secret},
      body:JSON.stringify(body),
    })
    const result=await response.json()
    if (response.ok) return result as T
    if ([400,404,409].includes(response.status) && typeof result?.code==='string')
      throw new CustomizationError(response.status,result.code,'Short link request rejected')
  } catch (error) {
    if (error instanceof CustomizationError) throw error
  }
  throw new CustomizationError(502,'SHORTLINK_UNAVAILABLE','Short link service unavailable')
}

const query=z.object({
  namespace:z.enum(shortLinkNamespaces).optional(),status:z.enum(shortLinkStatuses).optional(),
  q:z.string().optional(),limit:z.string().optional(),offset:z.string().optional(),
}).strict()
export function listShortLinks(raw:unknown) {
  const input=query.safeParse(raw)
  if (!input.success) throw new CustomizationError(400,'INVALID_QUERY','Check short link filters')
  return shortLinkRequest<AdminShortLinkListResponse>('?'+new URLSearchParams(input.data))
}

const field=z.string().trim().min(1).max(512)
const create=z.object({
  namespace:z.enum(['g','pay']).default('g'),target_url:z.string().min(1),title:z.string().optional(),
  custom_code:z.union([z.literal(''),z.string().regex(shortLinkCode)]).optional(),ttl_days:z.number().optional(),
  entity_type:field.optional(),entity_ref:field.optional(),idempotency_key:field.optional(),
}).strict()
export function createShortLink(raw:unknown,created_by:string) {
  const input=create.safeParse(raw)
  if (!input.success) throw new CustomizationError(400,'INVALID_LINK','Check the short link details')
  const {namespace,idempotency_key,...data}=input.data
  // Scope admin keys away from the opaque progress link IDs. A bill can also be identified by its URL.
  const key=idempotency_key ?? (namespace==='pay'?data.entity_ref ?? data.target_url:undefined)
  return shortLinkRequest<AdminShortLinkCreateResponse>('',{...data,namespace,created_by,
    idempotency_key:key && 'admin:'+namespace+':'+sha256(key)})
}

export async function revokeShortLink(rt:CustomizationRuntime,namespace:string,code:string) {
  if (!shortLinkNamespaces.some(n=>n===namespace) || !shortLinkCode.test(code))
    throw new CustomizationError(400,'INVALID_LINK','Check the namespace and code')
  // Revoke the bearer first. An unavailable shortener must never leave a usable track URL.
  if (namespace==='p') await rt.transaction(tx=>revokeProgressNotice(tx,'short_code',code))
  return shortLinkRequest<AdminShortLinkRevokeResponse>('/'+namespace+'/'+code+'/revoke',{})
}
