import { AbstractAuthModuleProvider } from '@medusajs/framework/utils'
import type { AuthenticationInput, AuthenticationResponse, AuthIdentityProviderService } from '@medusajs/framework/types'
import { database } from '../payment-shared/security'
import { feishuIdentity, feishuPermissions, verifyFeishuBridge, FeishuUser } from '../../lib/feishu-access'
import { currentFeishuPermissions,writeAccessRecord,ensureFeishuStaff } from '../../lib/staff-access'

export default class FeishuAuth extends AbstractAuthModuleProvider {
  static identifier='feishu'
  static DISPLAY_NAME='Feishu'
  async authenticate(input:AuthenticationInput,identities:AuthIdentityProviderService):Promise<AuthenticationResponse> {
    try {
      if(process.env.STAFF_IAM_ENABLED==='true'||process.env.FEISHU_ENABLED!=='true')throw new Error('Feishu login is not configured')
      const actor=String((input as any).actor_type)
      const adminOnly=process.env.FEISHU_ADMIN_ONLY==='true'
      if(adminOnly&&actor!=='user')throw new Error('Feishu login is available only for the administrator account')
      const request=verifyFeishuBridge(input.body?.assertion,input.body?.signature,process.env.FEISHU_BRIDGE_SECRET||'',actor,process.env.FEISHU_CALLBACK_ORIGIN||process.env.STOREFRONT_URL!)
      // Feishu's authen/v1/authorize documentation currently pairs PKCE with
      // authen/v2/oauth/token. Keep the original verifier and browser state;
      // never retry a consumed code or fall back to an exchange without PKCE.
      const response=await fetch('https://open.feishu.cn/open-apis/authen/v2/oauth/token',{method:'POST',headers:{'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify({grant_type:'authorization_code',client_id:process.env.FEISHU_APP_ID!,client_secret:process.env.FEISHU_APP_SECRET!,code:request.code,redirect_uri:request.redirect_uri,code_verifier:request.verifier}),signal:AbortSignal.timeout(15000)})
      const token:any=await response.json()
      // Only status and a numeric error code may enter logs. Never log the
      // authorization code, verifier, client secret or raw upstream response.
      if(!response.ok||token.code!==0||!token.access_token)throw new Error(`Feishu token exchange failed (HTTP ${response.status}; code ${Number.isInteger(token.code)?token.code:'unknown'}).`)
      const info=await fetch('https://open.feishu.cn/open-apis/authen/v1/user_info',{headers:{Authorization:'Bearer '+token.access_token},signal:AbortSignal.timeout(15000)})
      const result:any=await info.json()
      if(!info.ok||result.code!==0)throw new Error(`Feishu user verification failed (HTTP ${info.status}; code ${Number.isInteger(result.code)?result.code:'unknown'}).`)
      const data=result.data
      const user:FeishuUser={tenant_key:data.tenant_key,open_id:data.open_id,union_id:data.union_id,user_id:data.user_id,name:data.name}
      const id=feishuIdentity(user)
      if(!adminOnly){
        feishuPermissions(user)
        await writeAccessRecord('feishu-seen:'+id,{identity:id,user,last_seen:new Date().toISOString()})
        await ensureFeishuStaff(user)
      }
      const permissions=await currentFeishuPermissions(user)
      if(actor==='user'?!permissions.admin_id:!permissions.invoice)throw new Error('Your Feishu account has not been granted access. Contact the administrator.')
      const db=database(process.env.DATABASE_URL!)
      if(permissions.admin_id){
        const admin=await db.query('SELECT id FROM "user" WHERE id=$1 AND deleted_at IS NULL',[permissions.admin_id])
        if(!admin.rows.length)throw new Error('The linked administrator account is unavailable')
      }
      let identity
      try{identity=await identities.retrieve({entity_id:id})}catch(error:any){if(error.type!=='not_found')throw error;identity=await identities.create({entity_id:id,user_metadata:{feishu:user}})}
      identity=await identities.update(id,{user_metadata:{feishu:user}})
      const metadata={invoice_staff_id:permissions.invoice?id:null,user_id:permissions.admin_id}
      // Persist actor links so standard Medusa session/refresh handling works.
      await db.query('UPDATE auth_identity SET app_metadata=$2,updated_at=now() WHERE id=$1 AND deleted_at IS NULL',[identity.id,JSON.stringify(metadata)])
      return {success:true,authIdentity:{...identity,app_metadata:metadata}}
    }catch(error:any){return {success:false,error:error.message||'Feishu sign-in failed'}}
  }
  async register():Promise<AuthenticationResponse>{return {success:false,error:'Feishu access must be granted by an administrator'}}
}
