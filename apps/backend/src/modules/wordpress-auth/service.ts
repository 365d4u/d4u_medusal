import { AbstractAuthModuleProvider } from "@medusajs/framework/utils"
import type { AuthenticationInput, AuthenticationResponse, AuthIdentityProviderService } from "@medusajs/framework/types"

// Keep the provider registered so historical identities remain readable.
export default class WordPressAuth extends AbstractAuthModuleProvider {
  static identifier="wordpress"
  static DISPLAY_NAME="Migrated WordPress accounts"
  async authenticate(_input:AuthenticationInput, _identities:AuthIdentityProviderService):Promise<AuthenticationResponse> {
    return {success:false,error:"Invalid email or password"}
  }
  async register():Promise<AuthenticationResponse>{return {success:false,error:"Use email/password registration for a new account"}}
}
