import { shortLinkRequest } from './short-links'

type Entity = 'chat_notice_link' | 'chat_notice_batch_link' | 'order_progress_link'

export function isStageShortUrl(value: string): boolean {
  const base = (process.env.SHORTLINK_PUBLIC_BASE_URL?.trim() || 'https://s.365d4u.com').replace(/\/$/, '')
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && value === url.origin + url.pathname &&
      /^(?:\/[A-Za-z0-9_-]+)*\/p\/[A-Za-z0-9]{8}$/.test(url.pathname) &&
      value.startsWith(base + '/') && /^\/p\/[A-Za-z0-9]{8}$/.test(value.slice(base.length))
  } catch {
    return false
  }
}

// Call only after the transaction that issued or checked the bearer has committed.
export async function shortenStageNoticeUrl(target_url: string, entity_type: Entity, entity_ref: string,
  created_by = 'system:stage_notice') {
  try {
    const result = await shortLinkRequest<{ short_url?: unknown }>('', {
      namespace: 'p', target_url, ttl_days: 7, entity_type, entity_ref, created_by,
      idempotency_key: entity_type === 'order_progress_link' ? entity_ref : entity_type + ':' + entity_ref,
    })
    if (typeof result?.short_url === 'string' && isStageShortUrl(result.short_url)) return result.short_url
  } catch {
    // Never log the service response, request headers or bearer URL.
  }
  console.warn('Stage notice short link unavailable, using original URL', { entity_type })
  return target_url
}
