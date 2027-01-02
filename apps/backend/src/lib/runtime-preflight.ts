import { iamIssues } from '../modules/staff-iam/config'
import { isIP } from 'node:net'
import { deliveryEngineIssues } from './delivery-engine-guard'
import { migrationDirectory } from './migration-directory'
import { assertMigrationsCurrent } from '../shared/db-migrate'
import { Pool } from 'pg'
import type { Connection } from '../modules/customization/store'
import { accountSmtpKeys, accountSmtpSettings } from './paid-smtp'
import { registerShutdownHook } from './graceful-shutdown'

const required = [
  'BUSINESS_ENVIRONMENT','DATABASE_URL','REDIS_URL','JWT_SECRET','COOKIE_SECRET','CUSTOMER_AUTH_OTP_SECRET',
  'STOREFRONT_URL','CUSTOM_STOREFRONT_URL','PUBLIC_BACKEND_URL','STORE_CORS','ADMIN_CORS','AUTH_CORS',
  'CUSTOMER_AUTH_TRUSTED_PROXIES','STAFF_ACCESS_ENABLED','R2_ENDPOINT','R2_BUCKET','R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY','PAID_SMTP_HOST','PAID_SMTP_FROM',
]
export function productionRuntime(env: NodeJS.ProcessEnv) {
  return env.NODE_ENV==='production' || env.BUSINESS_ENVIRONMENT==='production'
}

export function runtimeIssues(env: NodeJS.ProcessEnv) {
  if (!productionRuntime(env)) return []
  const keys = [...required]
  if (env.CRM_INTEGRATION_ENABLED==='true') keys.push('CRM_INTEGRATION_SECRET')
  if (env.STAFF_IAM_ENABLED!=='true' && env.FEISHU_ENABLED==='true') keys.push('FEISHU_APP_ID','FEISHU_APP_SECRET','FEISHU_BRIDGE_SECRET','FEISHU_TENANT_KEY')
  if (env.CUSTOM_ORDER_WEBHOOK_URL || env.CUSTOM_ORDER_WEBHOOK_SECRET) keys.push('CUSTOM_ORDER_WEBHOOK_URL','CUSTOM_ORDER_WEBHOOK_SECRET')
  if (env.CUSTOM_ORDER_AMQP_URL || env.CUSTOM_ORDER_AMQP_QUEUE) keys.push('CUSTOM_ORDER_AMQP_URL','CUSTOM_ORDER_AMQP_QUEUE')
  if (env.PAYPAL_ENABLED==='true') keys.push('PAYPAL_CLIENT_ID','PAYPAL_CLIENT_SECRET','PAYPAL_WEBHOOK_ID','PAYPAL_ENVIRONMENT')
  if (env.OCEAN_ENABLED==='true' || env.APPLEPAY_ENABLED==='true') keys.push('OCEAN_ACCOUNT','OCEAN_TERMINAL','OCEAN_SECURE_CODE','OCEAN_ENVIRONMENT')
  if (env.PAID_SMTP_USER?.trim() || env.PAID_SMTP_PASSWORD?.trim()) keys.push('PAID_SMTP_USER','PAID_SMTP_PASSWORD')
  const issues = new Set(keys.filter(k=>!env[k]?.trim()))
  const hasAccountSmtp = accountSmtpKeys.some(k=>Boolean(env[k]?.trim()))
  if (hasAccountSmtp) {
    if (!env.ACCOUNT_SMTP_FROM?.trim()) issues.add('ACCOUNT_SMTP_FROM')
    if (env.ACCOUNT_SMTP_USER?.trim() || env.ACCOUNT_SMTP_PASSWORD?.trim()) {
      if (!env.ACCOUNT_SMTP_USER?.trim()) issues.add('ACCOUNT_SMTP_USER')
      if (!env.ACCOUNT_SMTP_PASSWORD?.trim()) issues.add('ACCOUNT_SMTP_PASSWORD')
    }
    if (!accountSmtpSettings(env)) {
      if (!env.ACCOUNT_SMTP_USER?.trim() && !env.ACCOUNT_SMTP_PASSWORD?.trim()
        && !env.ACCOUNT_SMTP_HOST?.trim()
        && (env.PAID_SMTP_USER?.trim() || env.PAID_SMTP_PASSWORD?.trim())) {
        issues.add('ACCOUNT_SMTP_USER')
        issues.add('ACCOUNT_SMTP_PASSWORD')
      } else if (!issues.has('ACCOUNT_SMTP_FROM') && !issues.has('ACCOUNT_SMTP_USER')
        && !issues.has('ACCOUNT_SMTP_PASSWORD') && !issues.has('PAID_SMTP_HOST')) {
        issues.add('ACCOUNT_SMTP')
      }
    }
  }
  for (const key of iamIssues(env, true)) issues.add(key)
  for (const key of deliveryEngineIssues(env)) issues.add(key)
  if (!['test','production'].includes(env.BUSINESS_ENVIRONMENT ?? '')) issues.add('BUSINESS_ENVIRONMENT')
  if (env.STAFF_ACCESS_ENABLED!=='true') issues.add('STAFF_ACCESS_ENABLED')
  if (env.MEDUSA_MEDIA_PROVIDER && env.MEDUSA_MEDIA_PROVIDER!=='r2') issues.add('MEDUSA_MEDIA_PROVIDER')
  const secrets = new Set<string>()
  for (const key of ['JWT_SECRET','COOKIE_SECRET','CUSTOMER_AUTH_OTP_SECRET']) {
    const value = env[key]?.trim() || ''
    if (value.length<32 || secrets.has(value)) issues.add(key)
    secrets.add(value)
  }
  if (env.CUSTOMER_AUTH_TRUSTED_PROXIES?.split(',').some(ip=>!isIP(ip.trim()))) issues.add('CUSTOMER_AUTH_TRUSTED_PROXIES')
  const validPort = (value: string | undefined) => {
    const trimmed = value?.trim()
    return !trimmed || (/^[0-9]+$/.test(trimmed) && +trimmed>0 && +trimmed<=65535)
  }
  if (!validPort(env.PAID_SMTP_PORT)) issues.add('PAID_SMTP_PORT')
  if (!validPort(env.ACCOUNT_SMTP_PORT)) issues.add('ACCOUNT_SMTP_PORT')
  for (const key of ['CUSTOM_STOREFRONT_URL','STOREFRONT_URL','PUBLIC_BACKEND_URL','R2_ENDPOINT','CUSTOM_ORDER_WEBHOOK_URL','REDIS_URL','DATABASE_URL']) {
    if (!env[key]) continue
    try {
      const url = new URL(env[key]!)
      if (!url.hostname || (key==='REDIS_URL' ? !['redis:','rediss:'].includes(url.protocol) :
          key==='DATABASE_URL' ? !['postgresql:','postgres:'].includes(url.protocol) :
            url.protocol!=='https:' || url.username || url.password || url.hash ||
            (key!=='CUSTOM_ORDER_WEBHOOK_URL' && (url.pathname!=='/' || url.search)))) issues.add(key)
    } catch { issues.add(key) }
  }
  return [...issues].sort()
}

/**
 * Controls whether startup preflight requires the legacy 11-table `d4u_invoice_change`
 * PostgreSQL triggers. Strictly defaults to `false` in Step 3C so both blue-green slots
 * can survive Step 3E trigger removal without boot failure.
 */
export function legacyInvoiceTriggersRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.LEGACY_INVOICE_TRIGGERS_REQUIRED ?? '').trim().toLowerCase()
  return raw === 'true' || raw === '1'
}

export async function invoiceAuditHealthy(db: Connection, env: NodeJS.ProcessEnv = process.env) {
  const requireLegacyTriggers = legacyInvoiceTriggersRequired(env)
  const legacyTriggerChecks = requireLegacyTriggers
    ? `
    AND to_regprocedure('d4u_invoice_snapshot(text,jsonb)') IS NOT NULL
    AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('d4u_invoice_audit')
      AND tgname='d4u_invoice_actor_name' AND tgfoid=to_regprocedure('d4u_set_invoice_actor_name()') AND tgenabled IN ('O','A'))
    AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['d4u_content_record','order','order_address','order_line_item',
      'order_item','order_change','payment_session','payment','capture','refund','payment_collection']) t(name)
      WHERE NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass(quote_ident(t.name))
        AND tgname='d4u_invoice_change' AND tgfoid=to_regprocedure('d4u_record_invoice_change()')
        AND tgenabled IN ('O','A')))`
    : ''
  const {rows:[row]} = await db.query(`SELECT
    to_regclass('public.d4u_invoice_audit') IS NOT NULL
    AND to_regclass('d4u_invoice_audit_event_key') IS NOT NULL
    AND to_regprocedure('d4u_invoice_actor_name(text)') IS NOT NULL
    AND to_regclass('public.d4u_invoice') IS NOT NULL
    AND to_regclass('public.d4u_invoice_item') IS NOT NULL
    AND to_regclass('public.d4u_invoice_refund') IS NOT NULL${legacyTriggerChecks} AS healthy`)
  return row?.healthy===true
}

let probe: Pool | undefined
async function closeProbeDatabase() {
  const current = probe
  probe = undefined
  if (current) await current.end().catch(() => {})
}
function probeDatabase(env: NodeJS.ProcessEnv) {
  if (!probe) {
    probe = new Pool({connectionString:env.DATABASE_URL,max:2,connectionTimeoutMillis:800,
      query_timeout:1000,statement_timeout:900,idleTimeoutMillis:5000,allowExitOnIdle:true})
    probe.on('error',()=>console.warn('Readiness database unavailable'))
    registerShutdownHook('runtime-preflight-pg-pool', closeProbeDatabase, { phase: 'resources' })
  }
  return probe
}

export async function runtimePreflight(env: NodeJS.ProcessEnv=process.env, db?: Connection) {
  const issues = runtimeIssues(env)
  if (issues.length) throw new Error(issues.join(', '))
  let healthy = false
  const connection = db ?? probeDatabase(env)
  try {
    healthy = productionRuntime(env) ? await invoiceAuditHealthy(connection, env) : !!(await connection.query('SELECT 1')).rows.length
  } catch { throw new Error('DATABASE_URL') }
  if (!healthy) throw new Error('invoice-audit')
  await assertMigrationsCurrent(connection, { dir: migrationDirectory(), allowMissingBaseline: true })
}

// Production runtime safety gate, invoked from instrumentation.ts during
// startup (after custom Medusa module shells were retired) and testable directly.
export async function checkProductionRuntime(env: NodeJS.ProcessEnv = process.env, db?: Connection) {
  if (productionRuntime(env)) await runtimePreflight(env, db)
}

export function startProductionRuntimePreflight(
  env: NodeJS.ProcessEnv = process.env,
  options: { db?: Connection; onFailure?: (error: unknown) => void } = {},
): Promise<void> | undefined {
  if (!productionRuntime(env)) return undefined
  const issues = runtimeIssues(env)
  if (issues.length) throw new Error(issues.join(', '))
  const onFailure = options.onFailure ?? ((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[runtime-preflight] Production startup check failed: ${message}`)
    process.exit(1)
  })
  return runtimePreflight(env, options.db).catch(onFailure)
}
