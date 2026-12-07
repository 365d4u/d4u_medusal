import { AbstractAuthModuleProvider } from "@medusajs/framework/utils"
import type { AuthenticationInput, AuthenticationResponse, AuthIdentityProviderService } from "@medusajs/framework/types"
import { createHmac } from "node:crypto"
import { compare } from "bcryptjs"

export async function verifyWordPressPassword(password:string,hash:string) {
  if(typeof password!=="string" || Buffer.byteLength(password)>4096 || !hash.startsWith("$wp$2"))return false
  return compare(createHmac("sha384","wp-sha384").update(password).digest("base64"),hash.slice(3))
}

export default class WordPressAuth extends AbstractAuthModuleProvider {
  static identifier="wordpress"
  static DISPLAY_NAME="Migrated WordPress accounts"
  async authenticate(input:AuthenticationInput, identities:AuthIdentityProviderService):Promise<AuthenticationResponse> {
    const {email,password}=input.body||{}
    const invalid={success:false,error:"Invalid email or password"}
    if(typeof email!=="string"||typeof password!=="string")return invalid
    try {
      const identity=await identities.retrieve({entity_id:email.trim().toLowerCase()})
      const provider=identity.provider_identities?.find(p=>p.provider==="wordpress")
      if(!provider || !await verifyWordPressPassword(password,String(provider.provider_metadata?.password_hash||"")))return invalid
      return {success:true,authIdentity:{...identity,provider_identities:identity.provider_identities?.map(p=>({...p,provider_metadata:{}}))}}
    }catch{return invalid}
  }
  async register():Promise<AuthenticationResponse>{return {success:false,error:"Use email/password registration for a new account"}}
}
