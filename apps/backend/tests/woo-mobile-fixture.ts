import { asValue } from '@medusajs/framework/awilix'
import type { MedusaResponse } from '@medusajs/framework/http'
import { createMedusaContainer, Modules } from '@medusajs/framework/utils'
import type { MobileRequest } from '../src/compat/woo-mobile/auth'
import type { wooMobileRoute } from '../src/compat/woo-mobile/response'

export function mobileScope(lock = { execute: (_key: string, task: () => Promise<unknown>) => task() }) {
  const scope = createMedusaContainer()
  scope.register(Modules.LOCKING, asValue(lock))
  return scope
}

export async function runMobileRoute(handler: ReturnType<typeof wooMobileRoute>, request: Partial<MobileRequest>) {
  const response = {
    code: 200, headers: {} as Record<string,string>, body: undefined as unknown,
    setHeader(key: string, value: string) { this.headers[key] = value },
    status(code: number) { this.code = code; return this },
    json(body: unknown) { this.body = body; return this },
  }
  await handler({ scope: mobileScope(), ...request } as MobileRequest, response as unknown as MedusaResponse)
  return response
}
