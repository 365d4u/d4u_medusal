export const accountSmtpKeys = [
  'ACCOUNT_SMTP_HOST', 'ACCOUNT_SMTP_PORT', 'ACCOUNT_SMTP_SECURE',
  'ACCOUNT_SMTP_USER', 'ACCOUNT_SMTP_PASSWORD', 'ACCOUNT_SMTP_FROM',
] as const

export interface SmtpTransportOptions {
  host: string
  port: number
  secure: boolean
  requireTLS: true
  name?: string
  auth?: { user: string; pass: string }
  connectionTimeout: number
  greetingTimeout: number
  socketTimeout: number
}

export interface SmtpSettings {
  from: { name: string; address: string }
  options: SmtpTransportOptions
}

const fqdnPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i

function extractEhloName(override: string | undefined, fromAddress: string): string | undefined {
  const explicit = override?.trim()
  if (explicit && !/[\s\r\n]/.test(explicit)) return explicit
  const at = fromAddress.lastIndexOf('@')
  if (at <= 0 || at === fromAddress.length - 1) return undefined
  const domain = fromAddress.slice(at + 1).trim().toLowerCase()
  return fqdnPattern.test(domain) ? domain : undefined
}

function buildSmtpSettings(
  host: string | undefined, port: string | undefined, secure: string | undefined,
  user: string | undefined, pass: string | undefined, from: string | undefined,
  ehloName?: string | undefined,
): SmtpSettings | null {
  const cleanHost = host?.trim()
  const cleanFrom = from?.trim()
  if (!cleanHost || !cleanFrom) return null
  const hasUser = Boolean(user?.trim())
  const hasPass = Boolean(pass?.trim())
  // Fail closed on half-configured credentials instead of silently downgrading to unauthenticated relay.
  if (hasUser !== hasPass) return null
  const ehlo = extractEhloName(ehloName, cleanFrom)
  const options: SmtpTransportOptions = {
    host: cleanHost,
    port: Number(port?.trim() || 465),
    secure: (secure?.trim() || '') !== 'false',
    requireTLS: true,
    ...(ehlo ? { name: ehlo } : {}),
    ...(hasUser ? { auth: { user: user!.trim(), pass: pass! } } : {}),
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  }
  return {
    from: { name: '365D4U', address: cleanFrom },
    options,
  }
}

// Transport settings shared by invoice and custom-order mail.
export function paidSmtpSettings(env: NodeJS.ProcessEnv = process.env): SmtpSettings | null {
  return buildSmtpSettings(
    env.PAID_SMTP_HOST, env.PAID_SMTP_PORT, env.PAID_SMTP_SECURE,
    env.PAID_SMTP_USER, env.PAID_SMTP_PASSWORD, env.PAID_SMTP_FROM,
    env.PAID_SMTP_EHLO_NAME,
  )
}

// Optional isolated transport settings for account OTP mail. Falls back to PAID_SMTP_*
// when no ACCOUNT_SMTP_* variable is configured, and inherits unset HOST/PORT/SECURE.
// When inheriting an authenticated PAID_SMTP_HOST, ACCOUNT_SMTP_USER/PASSWORD remain
// required so misconfiguration cannot silently downgrade to unauthenticated sending.
export function accountSmtpSettings(env: NodeJS.ProcessEnv = process.env): SmtpSettings | null {
  if (!accountSmtpKeys.some(key => Boolean(env[key]?.trim()))) return paidSmtpSettings(env)
  const hasAccountHost = Boolean(env.ACCOUNT_SMTP_HOST?.trim())
  const hasAccountAuth = Boolean(env.ACCOUNT_SMTP_USER?.trim() || env.ACCOUNT_SMTP_PASSWORD?.trim())
  const paidUsesAuth = Boolean(env.PAID_SMTP_USER?.trim() || env.PAID_SMTP_PASSWORD?.trim())
  if (!hasAccountHost && paidUsesAuth && !hasAccountAuth) return null
  return buildSmtpSettings(
    env.ACCOUNT_SMTP_HOST?.trim() || env.PAID_SMTP_HOST,
    env.ACCOUNT_SMTP_PORT?.trim() || env.PAID_SMTP_PORT,
    env.ACCOUNT_SMTP_SECURE?.trim() || env.PAID_SMTP_SECURE,
    env.ACCOUNT_SMTP_USER,
    env.ACCOUNT_SMTP_PASSWORD,
    env.ACCOUNT_SMTP_FROM,
    env.PAID_SMTP_EHLO_NAME,
  )
}
