import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

export type FeishuUser = { tenant_key:string; open_id:string; union_id?:string; user_id?:string; name?:string }
export function feishuIdentity(user:FeishuUser) {
  if(!user?.tenant_key || !user?.open_id)throw new Error('Feishu returned an incomplete identity')
  return 'fstaff_'+createHash('sha256').update(user.tenant_key+':'+(user.union_id||user.open_id)).digest('hex').slice(0,32)
}
export function feishuPermissions(user:FeishuUser,env:NodeJS.ProcessEnv=process.env) {
  if(env.FEISHU_ENABLED!=='true'||!env.FEISHU_TENANT_KEY||user.tenant_key!==env.FEISHU_TENANT_KEY)throw new Error('This Feishu organization is not authorized')
  const keys=[`open:${user.open_id}`,...(user.union_id?[`union:${user.union_id}`]:[]),...(user.user_id?[`user:${user.user_id}`]:[])]
  const admins:Record<string,string>=JSON.parse(env.FEISHU_ADMIN_BINDINGS||'{}')
  const bindings=[...new Set(keys.map(key=>admins[key]).filter(Boolean))]
  if(bindings.length>1)throw new Error('Conflicting Feishu administrator bindings')
  if(env.FEISHU_ADMIN_ONLY==='true')return {invoice:false,admin_id:bindings[0]||null}
  const allowed:string[]=JSON.parse(env.FEISHU_INVOICE_ALLOWLIST||'[]')
  return {invoice:env.FEISHU_INVOICE_ACCESS==='app'||keys.some(key=>allowed.includes(key))||bindings.length===1,admin_id:bindings[0]||null}
}
export function verifyFeishuBridge(assertion:unknown,signature:unknown,secret:string,actor:string,origin:string,now=Date.now()) {
  if(typeof assertion!=='string'||assertion.length>10000||typeof signature!=='string'||!/^[a-f0-9]{64}$/.test(signature)||secret.length<32)throw new Error('Invalid Feishu login request')
  const expected=createHmac('sha256',secret).update(assertion).digest('hex')
  if(!timingSafeEqual(Buffer.from(signature),Buffer.from(expected)))throw new Error('Invalid Feishu login signature')
  const input=JSON.parse(assertion)
  if(!['user','invoice_staff'].includes(actor)||input.actor!==actor||!Number.isFinite(input.timestamp)||Math.abs(now-input.timestamp)>60000)throw new Error('Expired or mismatched Feishu login request')
  if(input.redirect_uri!==origin+'/api/staff/feishu/callback'||typeof input.code!=='string'||!input.code||input.code.length>2048||typeof input.verifier!=='string'||!/^[a-zA-Z0-9_-]{43,128}$/.test(input.verifier))throw new Error('Invalid Feishu authorization code or callback')
  return input
}
