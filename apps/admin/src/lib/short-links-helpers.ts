import {
  shortLinkCode,
  type AdminShortLinkCreateRequest,
  type ShortLinkNamespace,
  type ShortLinkStatus,
} from '../../../../packages/contracts/src/short-links.ts'

export const SHORT_LINK_MIN_TTL_DAYS = 1
export const SHORT_LINK_MAX_TTL_DAYS = 365
export const SHORT_LINK_PERMANENT_TTL_DAYS = 365
export const SHORT_LINK_PUBLIC_HOST = 'https://s.365d4u.com'

export type ShortLinkTtlPreset = 'permanent' | '7d' | '30d' | 'custom'

export const SHORT_LINK_TTL_PRESETS: readonly {
  key: ShortLinkTtlPreset
  labelZh: string
  labelEn: string
  days: number | null
}[] = [
  { key: 'permanent', labelZh: '永久', labelEn: 'Permanent', days: SHORT_LINK_PERMANENT_TTL_DAYS },
  { key: '7d', labelZh: '7天', labelEn: '7 Days', days: 7 },
  { key: '30d', labelZh: '30天', labelEn: '30 Days', days: 30 },
  { key: 'custom', labelZh: '自定义', labelEn: 'Custom', days: null },
] as const

export const SHORT_LINK_CATEGORY_FILTERS: readonly {
  value: 'all' | ShortLinkNamespace
  labelZh: string
  labelEn: string
}[] = [
  { value: 'all', labelZh: '全部', labelEn: 'All' },
  { value: 'pay', labelZh: '收款链接', labelEn: 'Payment Links' },
  { value: 'p', labelZh: '订单推进', labelEn: 'Order Progress' },
  { value: 'g', labelZh: '通用推广', labelEn: 'General Promo' },
] as const

export const SHORT_LINK_STATUS_FILTERS: readonly {
  value: 'all' | ShortLinkStatus
  labelZh: string
  labelEn: string
}[] = [
  { value: 'all', labelZh: '全部状态', labelEn: 'All Statuses' },
  { value: 'active', labelZh: '生效中', labelEn: 'Active' },
  { value: 'expired', labelZh: '已过期', labelEn: 'Expired' },
  { value: 'revoked', labelZh: '已停用', labelEn: 'Revoked' },
] as const

export function translateShortLinkCategory(category: ShortLinkNamespace): {
  zh: string
  en: string
  className: string
} {
  switch (category) {
    case 'pay':
      return {
        zh: '收款链接',
        en: 'Payment',
        className: 'border-[#0B0B0B]/20 bg-[#F7F6F3] text-[#0B0B0B] dark:border-border dark:bg-muted dark:text-foreground',
      }
    case 'p':
      return {
        zh: '订单推进',
        en: 'Order Progress',
        className: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-300',
      }
    case 'g':
      return {
        zh: '通用推广',
        en: 'General',
        className: 'border-[#E5E2DC] bg-[#FFFFFF] text-[#595959] dark:border-border dark:bg-card dark:text-muted-foreground',
      }
  }
}

export function translateShortLinkStatus(status: ShortLinkStatus): {
  zh: string
  en: string
  variant: 'success' | 'muted' | 'destructive'
} {
  switch (status) {
    case 'active':
      return { zh: '生效中', en: 'Active', variant: 'success' }
    case 'expired':
      return { zh: '已过期', en: 'Expired', variant: 'muted' }
    case 'revoked':
      return { zh: '已停用', en: 'Revoked', variant: 'destructive' }
  }
}

export function isValidCustomShortCode(code: string): boolean {
  return shortLinkCode.test(code)
}

export function isValidShortLinkTargetUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048 || /[\x00-\x1f\s]/.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password) return false
    return Boolean(parsed.hostname)
  } catch {
    return false
  }
}

export function resolveShortLinkTtlDays(
  preset: ShortLinkTtlPreset,
  customDaysInput: string
): number | null {
  if (preset === 'permanent') return SHORT_LINK_PERMANENT_TTL_DAYS
  if (preset === '7d') return 7
  if (preset === '30d') return 30
  const trimmed = customDaysInput.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const parsed = Number.parseInt(trimmed, 10)
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < SHORT_LINK_MIN_TTL_DAYS ||
    parsed > SHORT_LINK_MAX_TTL_DAYS
  ) {
    return null
  }
  return parsed
}

export interface ShortLinkDraftInput {
  targetUrl: string
  title: string
  customCode: string
  ttlPreset: ShortLinkTtlPreset
  customTtlDays: string
}

export type ValidateShortLinkDraftResult =
  | { ok: true; payload: AdminShortLinkCreateRequest }
  | { ok: false; errorZh: string; errorEn: string }

export function buildGeneralShortLinkPayload(
  draft: ShortLinkDraftInput
): ValidateShortLinkDraftResult {
  const targetUrl = draft.targetUrl.trim()
  if (!targetUrl) {
    return {
      ok: false,
      errorZh: '请输入目标链接',
      errorEn: 'Please enter a target URL.',
    }
  }
  if (!isValidShortLinkTargetUrl(targetUrl)) {
    return {
      ok: false,
      errorZh: '请输入有效的 HTTPS 目标链接（如 https://www.365d4u.com/...）',
      errorEn: 'Enter a valid HTTPS target URL (e.g. https://www.365d4u.com/...).',
    }
  }

  const title = draft.title.trim()
  if (title.length > 512) {
    return {
      ok: false,
      errorZh: '备注名称不能超过 512 个字符',
      errorEn: 'Title must be 512 characters or fewer.',
    }
  }

  const customCode = draft.customCode.trim()
  if (customCode && !isValidCustomShortCode(customCode)) {
    return {
      ok: false,
      errorZh: '自定义短码需为 3–32 位字母或数字开头，仅允许字母、数字、连字符和下划线',
      errorEn:
        'Custom code must be 3–32 characters, starting with a letter or digit, using letters, digits, hyphens, or underscores.',
    }
  }

  const ttlDays = resolveShortLinkTtlDays(draft.ttlPreset, draft.customTtlDays)
  if (ttlDays === null) {
    return {
      ok: false,
      errorZh: `有效期需为 ${SHORT_LINK_MIN_TTL_DAYS} 至 ${SHORT_LINK_MAX_TTL_DAYS} 天的整数`,
      errorEn: `Expiry must be an integer between ${SHORT_LINK_MIN_TTL_DAYS} and ${SHORT_LINK_MAX_TTL_DAYS} days.`,
    }
  }

  const payload: AdminShortLinkCreateRequest = {
    namespace: 'g',
    target_url: targetUrl,
    ttl_days: ttlDays,
  }
  if (title) payload.title = title
  if (customCode) payload.custom_code = customCode

  return { ok: true, payload }
}

/**
 * Builds an idempotent pay-category short link request for a payment bill.
 * Backend reuses any existing short link for the same invoice reference / URL.
 */
export function buildBillShortLinkPayload(params: {
  targetUrl: string
  entityRef: string
  title?: string | null
}): AdminShortLinkCreateRequest {
  const cleanTarget = params.targetUrl.trim()
  const cleanRef = params.entityRef.trim()
  const cleanTitle = (params.title ?? '').trim().slice(0, 512)

  return {
    namespace: 'pay',
    target_url: cleanTarget,
    entity_type: 'invoice',
    entity_ref: cleanRef,
    ...(cleanTitle ? { title: cleanTitle } : {}),
  }
}

export function shortLinkDisplayText(value: string | null): string | null {
  const text = value?.trim()
  return text && !/OPL_[0-9a-f]{32}/i.test(text) ? text : null
}

export function truncateTargetUrl(url: string, maxLen = 58): string {
  const trimmed = url.trim()
  if (trimmed.length <= maxLen) return trimmed
  return `${trimmed.slice(0, Math.max(12, maxLen - 1))}…`
}

export function formatShortLinkErrorMessage(
  code: string | undefined,
  fallbackMessage: string,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  const isEn = locale === 'en'
  switch (code) {
    case 'SHORT_CODE_TAKEN':
      return isEn
        ? 'This custom short code is already in use. Please try another.'
        : '该自定义短码已被占用，请更换后重试。'
    case 'BLOCKED_TARGET':
      return isEn
        ? 'This destination host is not allowed for short links.'
        : '目标链接域名不在允许跳转的白名单范围内。'
    case 'INVALID_LINK':
      return isEn
        ? 'Please verify the target URL, short code, and expiry.'
        : '请检查目标链接、自定义短码与有效期是否符合要求。'
    case 'IDEMPOTENCY_CONFLICT':
      return isEn
        ? 'A conflicting short link already exists for this reference.'
        : '该关联单号已存在不同的短链记录，请刷新后核对。'
    case 'SHORTLINK_NOT_CONFIGURED':
    case 'SHORTLINK_UNAVAILABLE':
      return isEn
        ? 'Short link service is temporarily unavailable. Please try again later.'
        : '短链服务暂时不可用，请稍后重试。'
    default:
      return fallbackMessage
  }
}
