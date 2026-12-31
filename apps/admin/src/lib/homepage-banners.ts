import {
  HomepageHeroSlideSchema,
  HomepageHeroSlidesSchema,
  resolveHomepageHeroSlideStatus,
  type HomepageHeroSlide,
} from '@d4u/contracts/homepage-banners'
import type { AdminLocale } from './i18n'

export type HomepageBannerClickAction = 'link' | 'contact_menu' | 'none'
export type HomepageBannerStatus = 'live' | 'scheduled' | 'ended' | 'disabled'

export interface HomeBannerDraft {
  id: string
  enabled: boolean
  /** Local datetime string in Beijing time (UTC+8): `YYYY-MM-DDTHH:mm` or `""` */
  startsAtBeijing: string
  /** Local datetime string in Beijing time (UTC+8): `YYYY-MM-DDTHH:mm` or `""` */
  endsAtBeijing: string
  pcImageUrl: string
  mobileImageUrl: string
  clickAction: HomepageBannerClickAction
  linkUrl: string
  alt: string
  eyebrow: string
  title: string
  subtitle: string
  ctaLabel: string
  showDuringLiveSale: boolean
  /** Preserved non-edited fields (such as pc_video_url/mobile_video_url/video_url or custom extensions) */
  extraFields?: Record<string, unknown>
}

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000
const BEIJING_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/
const ACTIVE_SCRIPT_RE =
  /<\s*(script|iframe|object|embed)\b|\bon\w+\s*=|javascript\s*:|data\s*:\s*text\/html/i

const MANAGED_SLIDE_KEYS = new Set([
  'id',
  'enabled',
  'starts_at',
  'ends_at',
  'click_action',
  'pc_image_url',
  'image_url',
  'mobile_image_url',
  'link_url',
  'alt',
  'eyebrow',
  'title',
  'subtitle',
  'cta_label',
  'show_during_live_sale',
])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function pad2(num: number): string {
  return String(num).padStart(2, '0')
}

export function bannerPreviewSrc(src: string): string {
  if (!src.startsWith('/images/')) return src
  const storefront = process.env.NEXT_PUBLIC_STOREFRONT_URL?.trim() || 'https://www.365d4u.com'
  return storefront.replace(/\/+$/, '') + src
}

export function generateBannerId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return `banner-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Converts a UTC ISO timestamp into a Beijing time (`UTC+8`) `datetime-local` input value
 * (`YYYY-MM-DDTHH:mm`). Returns `""` when empty or invalid.
 */
export function utcIsoToBeijingInput(iso: string | null | undefined): string {
  if (!iso || typeof iso !== 'string') return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const shifted = new Date(ms + BEIJING_OFFSET_MS)
  const year = shifted.getUTCFullYear()
  const month = pad2(shifted.getUTCMonth() + 1)
  const day = pad2(shifted.getUTCDate())
  const hour = pad2(shifted.getUTCHours())
  const minute = pad2(shifted.getUTCMinutes())
  return `${year}-${month}-${day}T${hour}:${minute}`
}

/**
 * Parses a Beijing time (`UTC+8`) `YYYY-MM-DDTHH:mm` (or `YYYY-MM-DD HH:mm`) input string
 * into a canonical UTC ISO Z string. Returns `{ ok: true, iso: null }` for empty input.
 */
export function parseBeijingInputToUtcIso(
  raw: string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): { ok: true; iso: string | null } | { ok: false; error: string } {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (!trimmed) {
    return { ok: true, iso: null }
  }
  const match = BEIJING_DATETIME_RE.exec(trimmed)
  if (!match) {
    return {
      ok: false,
      error:
        locale === 'en'
          ? 'Enter a valid date and time.'
          : '请填写完整的日期与时间。',
    }
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = match[6] ? Number(match[6]) : 0

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return {
      ok: false,
      error:
        locale === 'en'
          ? 'Date or time value is out of range.'
          : '日期或时间超出有效范围。',
    }
  }

  const beijingWallUtcMs = Date.UTC(year, month - 1, day, hour, minute, second)
  const verify = new Date(beijingWallUtcMs)
  if (
    verify.getUTCFullYear() !== year ||
    verify.getUTCMonth() + 1 !== month ||
    verify.getUTCDate() !== day
  ) {
    return {
      ok: false,
      error:
        locale === 'en'
          ? 'Invalid calendar date.'
          : '日期不存在，请核对月份与日期。',
    }
  }

  const utcMs = beijingWallUtcMs - BEIJING_OFFSET_MS
  return { ok: true, iso: new Date(utcMs).toISOString() }
}

/**
 * Formats a UTC ISO timestamp in `America/New_York` (automatically handling EST / EDT),
 * e.g. `2026-12-31 20:30 EST` or `2026-07-01 08:00 EDT`.
 */
export function formatNewYorkTimeFromUtcIso(
  iso: string | null | undefined
): string | null {
  if (!iso || typeof iso !== 'string') return null
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    hourCycle: 'h23',
    timeZoneName: 'short',
  })
  const parts = formatter.formatToParts(new Date(ms))
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find(p => p.type === type)?.value ?? ''
  const year = pick('year')
  const month = pick('month')
  const day = pick('day')
  const rawHour = pick('hour')
  const hour = rawHour === '24' ? '00' : rawHour
  const minute = pick('minute')
  const tz = pick('timeZoneName')
  if (!year || !month || !day || !hour || !minute) return null
  return tz
    ? `${year}-${month}-${day} ${hour}:${minute} ${tz}`
    : `${year}-${month}-${day} ${hour}:${minute}`
}

/**
 * Converts a Beijing `datetime-local` input value directly into its corresponding
 * US Eastern (`America/New_York`, auto EST/EDT) display string.
 */
export function formatNewYorkTimeFromBeijingInput(
  beijingInput: string | null | undefined
): string | null {
  const parsed = parseBeijingInputToUtcIso(beijingInput)
  if (!parsed.ok || !parsed.iso) return null
  return formatNewYorkTimeFromUtcIso(parsed.iso)
}

export function formatBeijingTimeFromUtcIso(
  iso: string | null | undefined
): string | null {
  const input = utcIsoToBeijingInput(iso)
  return input ? input.replace('T', ' ') : null
}

export function createEmptyBannerDraft(id: string = generateBannerId()): HomeBannerDraft {
  return {
    id,
    enabled: true,
    startsAtBeijing: '',
    endsAtBeijing: '',
    pcImageUrl: '',
    mobileImageUrl: '',
    clickAction: 'link',
    linkUrl: '',
    alt: '',
    eyebrow: '',
    title: '',
    subtitle: '',
    ctaLabel: '',
    showDuringLiveSale: false,
  }
}

function inferClickActionFromRaw(
  rawAction: unknown,
  rawLink: unknown
): HomepageBannerClickAction {
  if (rawAction === 'link' || rawAction === 'contact_menu' || rawAction === 'none') {
    return rawAction
  }
  const link = typeof rawLink === 'string' ? rawLink.trim() : ''
  if (link === '/contact#open-contact' || link === '#open-contact') {
    return 'contact_menu'
  }
  return link ? 'link' : 'none'
}

/**
 * Reads `homepage_settings` slides from `value.data?.slides ?? value.slides ?? []`
 * and converts each entry into an editable `HomeBannerDraft`, preserving original IDs
 * and any extra fields (e.g. video URLs).
 */
export function extractHomepageBannersFromValue(
  value: Record<string, unknown> | null | undefined
): HomeBannerDraft[] {
  if (!isPlainObject(value)) return []
  const rawSlides =
    isPlainObject(value.data) && Array.isArray(value.data.slides)
      ? value.data.slides
      : Array.isArray(value.slides)
        ? value.slides
        : []

  return rawSlides.flatMap((entry, index) => {
    if (!isPlainObject(entry)) return []
    const parsed = HomepageHeroSlideSchema.safeParse(entry)
    const row: Record<string, unknown> = parsed.success ? parsed.data : entry

    const id =
      typeof row.id === 'string' && row.id.trim()
        ? row.id.trim()
        : `banner-${index + 1}`
    const pcImage =
      typeof row.pc_image_url === 'string' && row.pc_image_url.trim()
        ? row.pc_image_url.trim()
        : typeof row.image_url === 'string' && row.image_url.trim()
          ? row.image_url.trim()
          : ''
    const mobileImage =
      typeof row.mobile_image_url === 'string' ? row.mobile_image_url.trim() : ''
    const clickAction = inferClickActionFromRaw(row.click_action, row.link_url)
    const rawLink = typeof row.link_url === 'string' ? row.link_url.trim() : ''
    const linkUrl = clickAction === 'link' ? rawLink : ''

    const extraFields: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(entry)) {
      if (MANAGED_SLIDE_KEYS.has(k)) continue
      extraFields[k] = v
    }

    const draft: HomeBannerDraft = {
      id,
      enabled: row.enabled !== false,
      startsAtBeijing: utcIsoToBeijingInput(
        typeof row.starts_at === 'string' ? row.starts_at : null
      ),
      endsAtBeijing: utcIsoToBeijingInput(
        typeof row.ends_at === 'string' ? row.ends_at : null
      ),
      pcImageUrl: pcImage,
      mobileImageUrl: mobileImage,
      clickAction,
      linkUrl,
      alt: typeof row.alt === 'string' ? row.alt : '',
      eyebrow: typeof row.eyebrow === 'string' ? row.eyebrow : '',
      title: typeof row.title === 'string' ? row.title : '',
      subtitle: typeof row.subtitle === 'string' ? row.subtitle : '',
      ctaLabel: typeof row.cta_label === 'string' ? row.cta_label : '',
      showDuringLiveSale: row.show_during_live_sale === true,
      ...(Object.keys(extraFields).length > 0 ? { extraFields } : {}),
    }
    return [draft]
  })
}

/**
 * Evaluates a draft's live display status using the shared contract helper
 * `resolveHomepageHeroSlideStatus(slide, serverNowMs)`.
 */
export function resolveBannerDraftStatus(
  draft: Pick<HomeBannerDraft, 'enabled' | 'startsAtBeijing' | 'endsAtBeijing'>,
  serverNowMs: number
): HomepageBannerStatus {
  const startsParsed = parseBeijingInputToUtcIso(draft.startsAtBeijing)
  const endsParsed = parseBeijingInputToUtcIso(draft.endsAtBeijing)
  return resolveHomepageHeroSlideStatus(
    {
      enabled: draft.enabled,
      starts_at: startsParsed.ok ? startsParsed.iso : null,
      ends_at: endsParsed.ok ? endsParsed.iso : null,
    },
    serverNowMs
  )
}

export function translateBannerStatus(
  status: HomepageBannerStatus,
  locale: AdminLocale = 'zh-CN'
): string {
  const isEn = locale === 'en'
  switch (status) {
    case 'live':
      return isEn ? 'Live' : '展示中'
    case 'scheduled':
      return isEn ? 'Scheduled' : '待上线'
    case 'ended':
      return isEn ? 'Ended' : '已结束'
    case 'disabled':
      return isEn ? 'Hidden' : '已下架'
  }
}

export function reorderHomeBanners(
  items: readonly HomeBannerDraft[],
  fromIndex: number,
  toIndex: number
): HomeBannerDraft[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length ||
    fromIndex === toIndex
  ) {
    return [...items]
  }
  const next = [...items]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return next
}

function isValidSiteOrHttpUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return true
  if (/[\\\x00-\x1f]/.test(trimmed) || ACTIVE_SCRIPT_RE.test(trimmed)) return false
  if (/^\/(?!\/)/.test(trimmed)) return true
  try {
    const parsed = new URL(trimmed)
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      !parsed.username &&
      !parsed.password
    )
  } catch {
    return false
  }
}

function hasPreservedVideo(extraFields?: Record<string, unknown>): boolean {
  if (!extraFields) return false
  return ['pc_video_url', 'mobile_video_url', 'video_url'].some(
    key => typeof extraFields[key] === 'string' && extraFields[key].trim().length > 0
  )
}

export function getBannerScheduleRangeError(
  draft: Pick<HomeBannerDraft, 'startsAtBeijing' | 'endsAtBeijing'>,
  locale: AdminLocale = 'zh-CN'
): string | null {
  const start = parseBeijingInputToUtcIso(draft.startsAtBeijing, locale)
  if (!start.ok) return start.error
  const end = parseBeijingInputToUtcIso(draft.endsAtBeijing, locale)
  if (!end.ok) return end.error
  if (start.iso && end.iso && Date.parse(end.iso) <= Date.parse(start.iso)) {
    return locale === 'en'
      ? 'End time must be later than start time.'
      : '定时下架时间必须晚于定时上架时间。'
  }
  return null
}

/**
 * Validates and serializes ordered Banner drafts into the contract-compliant `slides` array
 * ready for `{ key: "homepage_settings", revision, value: { slides } }`.
 */
export function validateAndSerializeHomeBanners(
  drafts: readonly HomeBannerDraft[],
  locale: AdminLocale = 'zh-CN'
): { ok: true; slides: HomepageHeroSlide[] } | { ok: false; error: string } {
  const isEn = locale === 'en'
  const seenIds = new Set<string>()
  const serialized: Record<string, unknown>[] = []

  for (let i = 0; i < drafts.length; i++) {
    const draft = drafts[i]
    const label = isEn ? `Banner #${i + 1}` : `第 ${i + 1} 张 Banner`

    const id = draft.id.trim()
    if (!id) {
      return {
        ok: false,
        error: isEn ? `${label} is missing an identifier.` : `${label} 缺少唯一标识，请删除后重新新增。`,
      }
    }
    if (seenIds.has(id)) {
      return {
        ok: false,
        error: isEn ? `${label} has a duplicate identifier.` : `${label} 标识重复，请重新添加。`,
      }
    }
    seenIds.add(id)

    const pcImage = draft.pcImageUrl.trim()
    const mobileImage = draft.mobileImageUrl.trim()
    if (!pcImage && !mobileImage && !hasPreservedVideo(draft.extraFields)) {
      return {
        ok: false,
        error: isEn
          ? `${label}: please upload or paste at least one desktop or mobile image.`
          : `${label}：请至少上传或粘贴一张电脑端或手机端封面图。`,
      }
    }
    if (pcImage && !isValidSiteOrHttpUrl(pcImage)) {
      return {
        ok: false,
        error: isEn
          ? `${label}: desktop image URL must be a valid HTTP(S) URL or site path.`
          : `${label}：电脑端图片地址格式无效，请填写有效的图片链接。`,
      }
    }
    if (mobileImage && !isValidSiteOrHttpUrl(mobileImage)) {
      return {
        ok: false,
        error: isEn
          ? `${label}: mobile image URL must be a valid HTTP(S) URL or site path.`
          : `${label}：手机端图片地址格式无效，请填写有效的图片链接。`,
      }
    }

    const startParsed = parseBeijingInputToUtcIso(draft.startsAtBeijing, locale)
    if (!startParsed.ok) {
      return {
        ok: false,
        error: isEn
          ? `${label}: invalid start time (${startParsed.error})`
          : `${label}：定时上架时间无效（${startParsed.error}）`,
      }
    }
    const endParsed = parseBeijingInputToUtcIso(draft.endsAtBeijing, locale)
    if (!endParsed.ok) {
      return {
        ok: false,
        error: isEn
          ? `${label}: invalid end time (${endParsed.error})`
          : `${label}：定时下架时间无效（${endParsed.error}）`,
      }
    }
    if (
      startParsed.iso &&
      endParsed.iso &&
      Date.parse(endParsed.iso) <= Date.parse(startParsed.iso)
    ) {
      return {
        ok: false,
        error: isEn
          ? `${label}: end time must be later than start time.`
          : `${label}：定时下架时间必须晚于定时上架时间。`,
      }
    }

    const linkUrl = draft.linkUrl.trim()
    if (draft.clickAction === 'link') {
      if (!linkUrl) {
        return {
          ok: false,
          error: isEn
            ? `${label}: please enter a destination link or change the click behavior.`
            : `${label}：已选择「跳转链接」，请填写跳转地址或切换其他点击行为。`,
        }
      }
      if (!isValidSiteOrHttpUrl(linkUrl)) {
        return {
          ok: false,
          error: isEn
            ? `${label}: destination link must be a site path (e.g. /shop) or HTTP(S) URL.`
            : `${label}：跳转链接格式无效，请填写站内路径（如 /shop）或有效网址。`,
        }
      }
    }

    const textFields = [
      draft.alt,
      draft.eyebrow,
      draft.title,
      draft.subtitle,
      draft.ctaLabel,
    ]
    if (textFields.some(value => ACTIVE_SCRIPT_RE.test(value))) {
      return {
        ok: false,
        error: isEn
          ? `${label}: text fields cannot contain script tags.`
          : `${label}：文案内容不允许包含脚本代码。`,
      }
    }

    const item: Record<string, unknown> = {
      ...(draft.extraFields ? structuredClone(draft.extraFields) : {}),
      id,
      enabled: draft.enabled,
      starts_at: startParsed.iso,
      ends_at: endParsed.iso,
      click_action: draft.clickAction,
      pc_image_url: pcImage || null,
      mobile_image_url: mobileImage || null,
      link_url: draft.clickAction === 'link' ? linkUrl : null,
      alt: draft.alt.trim() || null,
      eyebrow: draft.eyebrow.trim() || null,
      title: draft.title.trim() || null,
      subtitle: draft.subtitle.trim() || null,
      cta_label: draft.ctaLabel.trim() || null,
      show_during_live_sale: draft.showDuringLiveSale,
    }
    serialized.push(item)
  }

  const parsed = HomepageHeroSlidesSchema.safeParse(serialized)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return {
      ok: false,
      error: isEn
        ? `Banner configuration validation failed: ${issue?.message || 'invalid input'}`
        : `Banner 排期校验未通过，请核对图片地址、跳转链接或时间设置。`,
    }
  }

  return { ok: true, slides: parsed.data }
}

/**
 * Builds the exact slides-only POST payload for `POST /api/admin/store-management/website`
 * so sibling `homepage_settings` keys (top_ads, livestream, categories, videos, etc.)
 * are never overwritten.
 */
export function buildHomeBannersSavePayload(
  slides: readonly HomepageHeroSlide[],
  revision: string
): {
  key: 'homepage_settings'
  revision: string
  value: { slides: HomepageHeroSlide[] }
} {
  return {
    key: 'homepage_settings',
    revision,
    value: {
      slides: [...slides],
    },
  }
}
