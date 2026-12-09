import EmailPassAuthProvider from '@medusajs/medusa/auth-emailpass'
import { AbstractAuthModuleProvider, ModuleProvider, Modules } from '@medusajs/framework/utils'
import type { ModuleProviderExports } from '@medusajs/framework/types'

export type EmailPassAuthServiceConstructor = new (...args: any[]) => AbstractAuthModuleProvider & {
  provider: string
  authenticate: (...args: any[]) => Promise<any>
  register: (...args: any[]) => Promise<any>
  update: (...args: any[]) => Promise<any>
}

export function resolveEmailPassAuthService(
  providerExports: Pick<ModuleProviderExports, 'services'> = EmailPassAuthProvider
): EmailPassAuthServiceConstructor {
  const services = providerExports?.services
  if (!Array.isArray(services) || !services.length) {
    throw new Error('Unable to resolve EmailPassAuthService from @medusajs/medusa/auth-emailpass')
  }
  const service =
    services.find((candidate: any) => candidate?.identifier === 'emailpass') ??
    services.find((candidate: any) => candidate?.name === 'EmailPassAuthService')
  if (typeof service !== 'function') {
    throw new Error('Unable to resolve EmailPassAuthService by provider identifier or class name')
  }
  return service as unknown as EmailPassAuthServiceConstructor
}

const BaseEmailPassAuthService = resolveEmailPassAuthService()

export class CustomerEmailPass extends BaseEmailPassAuthService {
  static identifier = 'customer-emailpass'
  static DISPLAY_NAME = 'Customer email/password'
}

export default ModuleProvider(Modules.AUTH, { services: [CustomerEmailPass] })
