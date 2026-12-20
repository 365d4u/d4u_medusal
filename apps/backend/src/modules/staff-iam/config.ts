import { hkdfSync } from 'node:crypto'

export const iamEnabled = () => process.env.STAFF_IAM_ENABLED === 'true'
export const passwordEnabled = () => process.env.STAFF_PASSWORD_LOGIN_ENABLED
  ? process.env.STAFF_PASSWORD_LOGIN_ENABLED === 'true' : !iamEnabled()

function validUrl(value: string) {
  const url = new URL(value)
  return (url.protocol === 'https:' || (url.protocol === 'http:' &&
    ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) &&
    !url.username && !url.password && !/[\\\s?#]/.test(value) && !value.includes('@') &&
    (url.href === value || url.origin === value)
}

export function iamIssues(env: NodeJS.ProcessEnv, production: boolean) {
  const issues = new Set<string>()
  for (const flag of ['STAFF_IAM_ENABLED','STAFF_PASSWORD_LOGIN_ENABLED']) {
    if (env[flag] && !['true','false'].includes(env[flag]!)) issues.add(flag)
  }
  for (const key of ['STAFF_CONSOLE_ORIGIN','STAFF_CONSOLE_LOGOUT_REDIRECT_URI']) {
    const value = env[key]
    if (!value) continue
    try {
      if (!validUrl(value) || (key === 'STAFF_CONSOLE_ORIGIN' && new URL(value).origin !== value))
        issues.add(key)
    } catch { issues.add(key) }
  }
  const basePath = env.STAFF_CONSOLE_BASE_PATH
  if (basePath && (basePath.length > 64 || !/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(basePath)))
    issues.add('STAFF_CONSOLE_BASE_PATH')
  if (env.STAFF_LEGACY_SSO_SECRET && (env.STAFF_LEGACY_SSO_SECRET.trim().length < 32 ||
      env.BUSINESS_ENVIRONMENT !== 'test' || env.STAFF_IAM_ENABLED !== 'true' ||
      env.FEISHU_ENABLED !== 'true' || !env.FEISHU_TENANT_KEY?.trim() ||
      !env.STAFF_CONSOLE_ORIGIN?.startsWith('https://') ||
      env.IAM_REDIRECT_URI !== env.STAFF_CONSOLE_ORIGIN+'/auth/staff/iam/callback'))
    issues.add('STAFF_LEGACY_SSO_SECRET')
  if (env.STAFF_CONSOLE_ORIGIN) {
    const bff = env.STAFF_CONSOLE_BFF_SECRET?.trim() || ''
    const otherSecrets = [env.JWT_SECRET,env.COOKIE_SECRET,env.STAFF_IAM_TOKEN_ENCRYPTION_KEY]
    if ((production || env.STAFF_CONSOLE_BFF_SECRET) &&
      (bff.length < 32 || otherSecrets.some(value => value?.trim() === bff))) issues.add('STAFF_CONSOLE_BFF_SECRET')
  }
  if (env.STAFF_IAM_ENABLED !== 'true') return [...issues]
  const age = env.STAFF_IAM_COOKIE_MAX_AGE_SECONDS
  if (age !== undefined && (!/^[1-9]\d*$/.test(age) || Number(age) < 300 || Number(age) > 7776000))
    issues.add('STAFF_IAM_COOKIE_MAX_AGE_SECONDS')
  for (const key of ['IAM_CLIENT_ID','IAM_CLIENT_SECRET','IAM_SCOPES']) {
    if (!env[key]?.trim()) issues.add(key)
  }
  for (const key of ['IAM_ISSUER','IAM_RESOURCE','IAM_INTERNAL_RESOURCE','IAM_REDIRECT_URI',
    'IAM_ORIGIN','STAFF_IAM_LOGOUT_REDIRECT_URI']) {
    const value = env[key]
    if (!value && ['IAM_ORIGIN','STAFF_IAM_LOGOUT_REDIRECT_URI'].includes(key)) continue
    try {
      if (!value || !validUrl(value) || (key === 'IAM_ORIGIN' && new URL(value).origin !== value) ||
        (key === 'IAM_ISSUER' && value.endsWith('/')) ||
        (key === 'IAM_RESOURCE' && new URL(value).href === new URL(env.IAM_ISSUER!).href) ||
        (key === 'IAM_REDIRECT_URI' && new URL(value).pathname !== '/auth/staff/iam/callback')) issues.add(key)
    } catch { issues.add(key) }
  }
  const secret = env.STAFF_IAM_TOKEN_ENCRYPTION_KEY?.trim()
  if (secret ? secret.length < 32 || [env.JWT_SECRET?.trim(),env.COOKIE_SECRET?.trim()].includes(secret)
    : production || !env.COOKIE_SECRET?.trim()) issues.add('STAFF_IAM_TOKEN_ENCRYPTION_KEY')
  try {
    const subjects = JSON.parse(env.STAFF_IAM_BOOTSTRAP_SUPER_ADMIN_SUBJECTS || '[]')
    if (!Array.isArray(subjects) || subjects.some(x => typeof x !== 'string' || !x.trim())) throw Error()
  } catch { issues.add('STAFF_IAM_BOOTSTRAP_SUPER_ADMIN_SUBJECTS') }
  const revoke = env.STAFF_IAM_REVOKE_SECRET
  if (revoke && (!/^[\w-]+$/.test(revoke) || Buffer.from(revoke,'base64url').toString('base64url') !== revoke))
    issues.add('STAFF_IAM_REVOKE_SECRET')
  return [...issues]
}

export function iamConfig(env = process.env) {
  if (env.STAFF_IAM_ENABLED !== 'true' ||
    iamIssues(env, env.NODE_ENV === 'production' || env.BUSINESS_ENVIRONMENT === 'production').length)
    throw new Error('Invalid staff IAM configuration')
  const issuer = env.IAM_ISSUER!
  const origin = env.IAM_ORIGIN || new URL(issuer).origin
  const redirect = env.IAM_REDIRECT_URI!
  const key = Buffer.from(hkdfSync('sha256', env.STAFF_IAM_TOKEN_ENCRYPTION_KEY?.trim() || env.COOKIE_SECRET!.trim(),
    '', 'd4u/staff-iam/v1', 32))
  const consoleOrigin = env.STAFF_CONSOLE_ORIGIN || undefined
  const consoleBasePath = env.STAFF_CONSOLE_BASE_PATH || ''
  const consoleBaseUrl = consoleOrigin ? consoleOrigin + consoleBasePath : undefined
  const consoleLoginUrl = consoleBaseUrl && consoleBaseUrl+'/login'
  const consoleBffSecret = consoleOrigin && (env.STAFF_CONSOLE_BFF_SECRET?.trim() ||
    Buffer.from(hkdfSync('sha256',key,'','d4u/staff-iam-console-bff/v1',32)).toString('base64url'))
  return {
    issuer, origin, redirect, appOrigin: new URL(redirect).origin, key,
    consoleOrigin, consoleBasePath, consoleBaseUrl, consoleLoginUrl, consoleBffSecret,
    legacySsoSecret: env.STAFF_LEGACY_SSO_SECRET?.trim() || undefined,
    consoleLogoutRedirect: env.STAFF_CONSOLE_LOGOUT_REDIRECT_URI || consoleLoginUrl,
    cookieMaxAgeMs: Number(env.STAFF_IAM_COOKIE_MAX_AGE_SECONDS ?? 2592000) * 1000,
    resource: env.IAM_RESOURCE!, internalResource: env.IAM_INTERNAL_RESOURCE!,
    clientId: env.IAM_CLIENT_ID!, clientSecret: env.IAM_CLIENT_SECRET!, scopes: env.IAM_SCOPES!,
    logoutRedirect: env.STAFF_IAM_LOGOUT_REDIRECT_URI,
    bootstrap: JSON.parse(env.STAFF_IAM_BOOTSTRAP_SUPER_ADMIN_SUBJECTS || '[]') as string[],
  }
}
export type IamConfig = ReturnType<typeof iamConfig>
