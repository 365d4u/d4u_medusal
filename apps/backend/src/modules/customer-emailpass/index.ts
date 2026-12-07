import { ModuleProvider, Modules } from '@medusajs/framework/utils'
import { EmailPassAuthService } from '@medusajs/auth-emailpass/dist/services/emailpass'
export class CustomerEmailPass extends EmailPassAuthService {
  static identifier='customer-emailpass'
  static DISPLAY_NAME='Customer email/password'
}
export default ModuleProvider(Modules.AUTH,{services:[CustomerEmailPass]})
