import type { MedusaContainer } from '@medusajs/framework/types'
import {
  accessSeconds,
  pgAccount,
  type PgAccountAdapter,
  type PgAccountLogger,
  type PgAccountOptions,
} from '../lib/auth/pg-account'

export { accessSeconds, pgAccount, type PgAccountAdapter, type PgAccountOptions }

function isContainer(value: unknown): value is MedusaContainer {
  return typeof value === 'object' && value !== null && typeof (value as MedusaContainer).resolve === 'function'
}

export function medusaAccount(scope?: MedusaContainer | PgAccountOptions): PgAccountAdapter {
  if (!scope) {
    return pgAccount()
  }
  if (!isContainer(scope)) {
    return pgAccount(scope)
  }
  const config = scope.resolve<{ projectConfig?: { http?: { jwtSecret?: string | Buffer } } }>(
    'configModule',
    { allowUnregistered: true }
  )
  const logger = scope.resolve<PgAccountLogger>('logger', { allowUnregistered: true })
  return pgAccount({
    jwtSecret: config?.projectConfig?.http?.jwtSecret,
    logger,
  })
}
