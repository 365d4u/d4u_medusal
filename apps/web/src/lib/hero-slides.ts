import type { HeroSlide } from './storefront-api.ts'

export const HERO_AUTOPLAY_INTERVAL_MS = 6000
export const HERO_SWIPE_THRESHOLD_PX = 40

export const CHRISTMAS_GIVEAWAY_HERO_SLIDE_ID = 'christmas-giveaway-party-2026'

export const CHRISTMAS_GIVEAWAY_HERO_ASSETS = {
  desktop: '/images/hero-christmas-giveaway-desktop.webp',
  mobile: '/images/hero-christmas-giveaway-mobile.webp',
} as const

export const CHRISTMAS_GIVEAWAY_HERO_SLIDE: HeroSlide = {
  id: CHRISTMAS_GIVEAWAY_HERO_SLIDE_ID,
  desktopImage: CHRISTMAS_GIVEAWAY_HERO_ASSETS.desktop,
  mobileImage: CHRISTMAS_GIVEAWAY_HERO_ASSETS.mobile,
  desktopVideo: null,
  mobileVideo: null,
  href: '/shop',
  alt: 'Christmas Giveaway Party — 5 LIVE shows, 9 giveaways in EVERY LIVE, extra gifts and NEW ICE waiting on 365D4U',
  eyebrow: 'CHRISTMAS GIVEAWAY PARTY',
  title: 'Christmas Giveaway Party',
  subtitle:
    'We’re going BIG this week — 5 LIVE shows · 9 giveaways in EVERY LIVE. EXTRA gifts & NEW ICE waiting on our website.',
  ctaLabel: 'Shop New Arrivals',
}

export function isChristmasGiveawayHeroSlide(slide: HeroSlide): boolean {
  if (slide.id === CHRISTMAS_GIVEAWAY_HERO_SLIDE_ID) return true
  const mediaPaths = [slide.desktopImage, slide.mobileImage].filter(
    (val): val is string => typeof val === 'string' && val.length > 0
  )
  if (mediaPaths.some((p) => p.includes('hero-christmas-giveaway'))) {
    return true
  }
  return Boolean(slide.alt && /christmas\s+giveaway\s+party/i.test(slide.alt))
}

/**
 * Composes the ordered homepage hero carousel slides:
 * - During active Live Sales, preserves the strict `showDuringLiveSale` CMS filter.
 * - Otherwise, prepends the approved Christmas Giveaway Party campaign slide as Slide 1
 *   and preserves all existing CMS hero slides (such as the Custom365D Clients reconnect
 *   banner and its contact-widget trigger) immediately after it without duplication.
 */
export function composeHomepageHeroSlides(
  cmsSlides: readonly HeroSlide[],
  options: { hasLiveSaleProducts?: boolean } = {}
): HeroSlide[] {
  if (options.hasLiveSaleProducts) {
    return cmsSlides.filter((slide) => slide.showDuringLiveSale)
  }

  if (cmsSlides.some(isChristmasGiveawayHeroSlide)) {
    return [...cmsSlides]
  }

  return [CHRISTMAS_GIVEAWAY_HERO_SLIDE, ...cmsSlides]
}

/**
 * Classifies a touch gesture delta into a horizontal carousel navigation action.
 * Requires horizontal displacement >= HERO_SWIPE_THRESHOLD_PX (40px) strictly larger
 * than vertical displacement so normal vertical page scrolling is never hijacked.
 */
export function resolveHeroSwipeDirection(
  dx: number,
  dy: number
): 'prev' | 'next' | null {
  if (
    Math.abs(dx) < HERO_SWIPE_THRESHOLD_PX ||
    Math.abs(dx) <= Math.abs(dy)
  ) {
    return null
  }
  return dx > 0 ? 'prev' : 'next'
}
