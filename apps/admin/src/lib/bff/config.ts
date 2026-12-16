export const ADMIN_AUTH_COOKIE_NAME = 'd4u_admin_token'

export function getMedusaBackendUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.MEDUSA_BACKEND_URL || 'http://127.0.0.1:9000').trim()
  return raw.replace(/\/+$/, '')
}

export function getPublicMedusaAdminUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.NEXT_PUBLIC_MEDUSA_ADMIN_URL || 'http://localhost:9000/app').trim()
  return raw.replace(/\/+$/, '')
}

export function getPublicStorefrontUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.NEXT_PUBLIC_STOREFRONT_URL || 'http://localhost:3001').trim()
  return raw.replace(/\/+$/, '')
}
