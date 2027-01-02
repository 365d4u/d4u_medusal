/**
 * P0 Woo Mobile & CRM Woo Compatibility Plugin Boundary Manifest.
 *
 * One-way architecture contract:
 * - Core modules (`src/server/{admin,store,auth,internal,webhooks,core}/**` except the single
 *   top-level plugin registration in `src/server/core/app.ts`, `src/modules/**`, `src/workflows/**`,
 *   and non-woocommerce `src/lib/**`) MUST NEVER import from `src/plugins/woo-compat/**`,
 *   `src/compat/woo-mobile/**`, or `src/server/woo-compat/**`.
 * - This plugin layer wraps all active Woo Mobile App and CRM invoice creation
 *   compatibility assets behind dual switches (`WOO_MOBILE_ENABLED` and
 *   `WOO_COMPAT_CREATE_ENABLED`) and a standalone Nginx include (`deploy/domains/www-woo-mobile.inc`)
 *   so it can be cleanly retired once business traffic fully migrates off Woo protocols.
 *
 * Step 3E mounts the 31 pure-PG Woo/CRM endpoints via the isolated Fastify 5 plugin
 * (`src/server/woo-compat/index.ts`) while honestly retaining the 5 Medusa-coupled
 * write endpoints on Express (`FASTIFY_COPROCESS_ENABLED=false` preserves 100% Express fallback).
 */

export const WOO_COMPAT_FEATURE_FLAGS = {
  wooMobile: 'WOO_MOBILE_ENABLED',
  crmInvoiceCreate: 'WOO_COMPAT_CREATE_ENABLED',
  crmWorkerIps: 'WOO_CRM_WORKER_IPS',
} as const

export interface WooCompatPluginStatus {
  readonly wooMobileEnabled: boolean
  readonly crmCreateEnabled: boolean
}

export function isWooMobileEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[WOO_COMPAT_FEATURE_FLAGS.wooMobile] === 'true'
}

export function isWooCompatCreateEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[WOO_COMPAT_FEATURE_FLAGS.crmInvoiceCreate] === 'true'
}

export function getWooCompatStatus(env: NodeJS.ProcessEnv = process.env): WooCompatPluginStatus {
  return {
    wooMobileEnabled: isWooMobileEnabled(env),
    crmCreateEnabled: isWooCompatCreateEnabled(env),
  }
}

export const WOO_COMPAT_PLUGIN_MANIFEST = {
  pluginId: 'woo-compat',
  protectionTier: 'P0',
  featureFlags: [
    WOO_COMPAT_FEATURE_FLAGS.wooMobile,
    WOO_COMPAT_FEATURE_FLAGS.crmInvoiceCreate,
  ],
  nginxInclude: 'deploy/domains/www-woo-mobile.inc',
  protectedExternalContracts: [
    '/wp-json/cus365d/v1/auto_create_order',
    '/wp-json/cus365d/v1/get_order_status',
    '/payit/',
  ],
  directories: [
    'apps/backend/src/plugins/woo-compat',
    'apps/backend/src/compat/woo-mobile',
    'apps/backend/src/server/woo-compat',
    'apps/backend/src/api/wp-json',
    'apps/backend/src/api/wp-admin',
    'apps/backend/src/api/wp-login.php',
    'apps/backend/src/api/xmlrpc.php',
  ],
  compatLibraries: [
    'apps/backend/src/lib/woocommerce-contract.ts',
    'apps/backend/src/lib/woocommerce-crm-invoice.ts',
    'apps/backend/src/lib/woocommerce-http.ts',
    'apps/backend/src/lib/woocommerce-logging.ts',
    'apps/backend/src/lib/woocommerce-repository.ts',
    'apps/backend/src/lib/woocommerce-snapshot.ts',
  ],
  middlewareHook: 'apps/backend/src/api/middlewares.ts',
} as const
