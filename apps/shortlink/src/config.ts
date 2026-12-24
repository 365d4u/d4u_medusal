import { createHash, timingSafeEqual } from 'node:crypto'

function https(raw: unknown) {
  if (typeof raw !== 'string' || !/^https:\/\/[^/\\]/i.test(raw) ||
      /[\s\\\x00-\x1f\x7f]/.test(raw) || !URL.canParse(raw)) return null
  const url = new URL(raw)
  return url.protocol === 'https:' && !url.username && !url.password ? url : null
}

function origin(raw: string) {
  const url = https(raw)
  if (!url || !/^https:\/\/[^/?#@]+\/?$/i.test(raw)) throw new Error('Expected HTTPS origin')
  return url.origin
}

function publicBase(raw: string) {
  // Check the original path because URL parsing collapses dot segments.
  const url = https(raw)
  if (!url || !/^https:\/\/[^/?#@]+(?:\/[a-z0-9_-]+)*\/?$/i.test(raw))
    throw new Error('Expected HTTPS shortlink base with an optional safe path')
  return url.origin + url.pathname.replace(/\/$/, '')
}

export function configuration(env: NodeJS.ProcessEnv) {
  const allowed = new Set((env.SHORTLINK_ALLOWED_ORIGINS ?? 'https://www.365d4u.com')
    .split(',').map(value => origin(value.trim())))
  const hosts = new Set((env.SHORTLINK_ALLOWED_HOSTS ?? '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean))
  for (const host of hosts) {
    if (!/^[a-z0-9.-]+$/.test(host) || new URL('https://' + host).hostname !== host)
      throw new Error('Expected an exact shortlink hostname')
  }
  const fallback = https(env.SHORTLINK_FALLBACK_URL ?? 'https://www.365d4u.com/track/expired')
  if (!fallback) throw new Error('Invalid fallback URL')
  return {
    fallback: fallback.href,
    base: publicBase(env.SHORTLINK_PUBLIC_BASE_URL ?? 'https://s.365d4u.com'),
    secret: env.SHORTLINK_API_TOKEN?.trim(),
    target(raw: unknown) {
      const url = https(raw)
      if (!url || url.href.length > 4096) return null
      const trustedHost = !url.port && (url.hostname.endsWith('.365d4u.com') || hosts.has(url.hostname))
      return trustedHost || allowed.has(url.origin) ? url.href : null
    },
  }
}

export type Config = ReturnType<typeof configuration>
const digest = (value: string) => createHash('sha256').update(value).digest()

export function authorized(secret: string, supplied: unknown) {
  return typeof supplied === 'string' && timingSafeEqual(digest(secret), digest(supplied))
}
