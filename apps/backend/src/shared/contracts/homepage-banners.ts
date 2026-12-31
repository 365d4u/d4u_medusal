// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { z } from 'zod'

const text = z.string().nullish()
const url = z.string().trim().refine(value => {
  if (!value) return true
  if (/[\\\x00-\x1f]/.test(value)) return false
  if (/^\/(?!\/)/.test(value)) return true
  try {
    const parsed = new URL(value)
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password
  } catch { return false }
}, 'Expected a site path or HTTP(S) URL')
const media = url.nullish()
const timestamp = z.iso.datetime().refine(value => Number.isFinite(Date.parse(value))).nullish()

export const HomepageHeroSlideSchema = z.looseObject({
  id: z.string().trim().min(1),
  enabled: z.boolean().default(true),
  starts_at: timestamp,
  ends_at: timestamp,
  click_action: z.enum(['link', 'contact_menu', 'none']).optional(),
  pc_image_url: media, image_url: media, mobile_image_url: media,
  video_url: media, pc_video_url: media, mobile_video_url: media,
  link_url: z.union([url, z.literal('#open-contact')]).nullish(),
  alt: text, eyebrow: text, title: text, subtitle: text, cta_label: text,
  show_during_live_sale: z.boolean().nullish(),
}).refine(s => !s.starts_at || !s.ends_at || Date.parse(s.ends_at) > Date.parse(s.starts_at),
  { path: ['ends_at'], message: 'ends_at must be later than starts_at' })
  .refine(s => s.click_action !== 'link' || !!s.link_url, { path: ['link_url'], message: 'link requires link_url' })
  .transform(s => ({
    ...s, click_action: s.click_action ?? (
      s.link_url === '/contact#open-contact' || s.link_url === '#open-contact' ? 'contact_menu' as const :
        s.link_url ? 'link' as const : 'none' as const),
  }))

export const HomepageHeroSlide = HomepageHeroSlideSchema
export type HomepageHeroSlide = z.output<typeof HomepageHeroSlideSchema>
export const HomepageHeroSlidesSchema = z.array(HomepageHeroSlideSchema)
  .refine(rows => new Set(rows.map(row => row.id)).size === rows.length, 'Duplicate slide id')

type Schedule = Partial<Pick<HomepageHeroSlide, 'enabled' | 'starts_at' | 'ends_at'>>
export function resolveHomepageHeroSlideStatus(slide: Schedule, nowMs: number) {
  if (slide.enabled === false) return 'disabled'
  if (slide.starts_at && nowMs < Date.parse(slide.starts_at)) return 'scheduled'
  if (slide.ends_at && nowMs >= Date.parse(slide.ends_at)) return 'ended'
  return 'live'
}

export function filterActiveHomepageHeroSlides(slides: readonly HomepageHeroSlide[], nowMs: number,
  options: { isLiveSale?: boolean } = {}): HomepageHeroSlide[] {
  return slides.filter(s => resolveHomepageHeroSlideStatus(s, nowMs) === 'live' &&
    (!options.isLiveSale || s.show_during_live_sale === true))
}

export function computeNextHomepageBannerChangeAt(slides: readonly Schedule[], nowMs: number): string | null {
  let next = Infinity
  for (const slide of slides) {
    if (slide.enabled === false) continue
    for (const value of [slide.starts_at, slide.ends_at]) {
      if (!value) continue
      const ms = Date.parse(value)
      if (ms > nowMs && ms < next) next = ms
    }
  }
  return Number.isFinite(next) ? new Date(next).toISOString() : null
}
