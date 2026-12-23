import { createHash, timingSafeEqual } from 'node:crypto'

function https(raw: unknown) {
  if (typeof raw !== 'string' || !/^https:\/\/[^/\\]/i.test(raw) ||
      /[\s\\\x00-\x1f\x7f]/.test(raw) || !URL.canParse(raw)) return null
  const url = new URL(raw)
  return url.protocol === 'https:' && !url.username && !url.password ? url : null
}

function origin(raw: string) {
  const url = https(raw)
  if (!url || url.href !== url.origin + '/') throw new Error('Expected HTTPS origin')
  return url.origin
}

export function configuration(env: NodeJS.ProcessEnv) {
  const allowed = new Set((env.SHORTLINK_ALLOWED_ORIGINS ?? 'https://www.365d4u.com')
    .split(',').map(value => origin(value.trim())))
  const fallback = https(env.SHORTLINK_FALLBACK_URL ?? 'https://www.365d4u.com/track/expired')
  if (!fallback) throw new Error('Invalid fallback URL')
  return {
    fallback: fallback.href,
    base: origin(env.SHORTLINK_PUBLIC_BASE_URL ?? 'https://s.365d4u.com'),
    secret: env.SHORTLINK_API_TOKEN?.trim(),
    target(raw: unknown) {
      const url = https(raw)
      return url && allowed.has(url.origin) && url.href.length <= 4096 ? url.href : null
    },
  }
}

export type Config = ReturnType<typeof configuration>
const digest = (value: string) => createHash('sha256').update(value).digest()

export function authorized(secret: string, supplied: unknown) {
  return typeof supplied === 'string' && timingSafeEqual(digest(secret), digest(supplied))
}
