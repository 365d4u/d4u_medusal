import * as z from 'zod'

export const LP_PAGE_SCHEMA_VERSION = 1 as const
export const LP_HEADER_MODES = ['minimal', 'standard'] as const
export type LpHeaderMode = (typeof LP_HEADER_MODES)[number]

export const LP_BLOCK_TYPES = [
  'hero',
  'trust-bar',
  'process-steps',
  'media-gallery',
  'material-compare',
  'reviews-grid',
  'estimator-cta',
  'faq-accordion',
  'closing-cta',
  'product-item',
  'waterfall-showcase',
] as const
export type LpBlockType = (typeof LP_BLOCK_TYPES)[number]

export const LP_BLOCK_VARIANTS = {
  hero: ['editorial-split', 'minimal-center', 'media-showcase'] as const,
  'trust-bar': ['inline-metrics', 'atelier-badges'] as const,
  'process-steps': ['four-step-grid', 'numbered-list'] as const,
  'media-gallery': ['filterable-lookbook', 'masonry-showcase'] as const,
  'material-compare': ['comparison-table', 'two-card-versus'] as const,
  'reviews-grid': ['editorial-quotes', 'compact-strip'] as const,
  'estimator-cta': ['split-calculator', 'compact-card'] as const,
  'faq-accordion': ['clean-divider', 'two-column'] as const,
  'closing-cta': ['obsidian-atelier', 'ivory-minimal'] as const,
  'product-item': ['product-grid', 'featured-spotlight', 'compact-carousel'] as const,
  'waterfall-showcase': ['pinterest-masonry', 'editorial-mosaic'] as const,
} as const

export interface LpBlockCatalogEntry {
  readonly type: LpBlockType
  readonly label: string
  readonly summary: string
  readonly variants: readonly string[]
  readonly defaultVariant: string
  readonly defaultTrackId: string
  readonly interactive: boolean
}

export const LP_BLOCK_CATALOG: readonly LpBlockCatalogEntry[] = [
  {
    type: 'hero',
    label: 'Hero Banner',
    summary: 'High-fashion editorial hero with headline, value proposition, dual CTAs, and optional media/metrics.',
    variants: LP_BLOCK_VARIANTS.hero,
    defaultVariant: 'editorial-split',
    defaultTrackId: 'lp_hero_section',
    interactive: false,
  },
  {
    type: 'trust-bar',
    label: 'Craftsmanship Trust Bar',
    summary: 'Quantified atelier guarantees, CAD turnaround metrics, hallmarking and delivery assurances.',
    variants: LP_BLOCK_VARIANTS['trust-bar'],
    defaultVariant: 'inline-metrics',
    defaultTrackId: 'lp_trust_bar',
    interactive: false,
  },
  {
    type: 'process-steps',
    label: 'Bespoke Process Steps',
    summary: 'Step-by-step transparent custom jewelry journey from sketch and 3D CAD to insured delivery.',
    variants: LP_BLOCK_VARIANTS['process-steps'],
    defaultVariant: 'four-step-grid',
    defaultTrackId: 'lp_process_steps',
    interactive: false,
  },
  {
    type: 'media-gallery',
    label: 'Curated Media Gallery',
    summary: 'Filterable vertical lookbook or structured 3-column commission showcase with per-piece CTA tracking.',
    variants: LP_BLOCK_VARIANTS['media-gallery'],
    defaultVariant: 'filterable-lookbook',
    defaultTrackId: 'lp_media_gallery',
    interactive: true,
  },
  {
    type: 'material-compare',
    label: 'Precious Metal Comparison',
    summary: 'Side-by-side comparison of 18K gold, 14K gold, and 925 sterling silver purity, durability, and starting prices.',
    variants: LP_BLOCK_VARIANTS['material-compare'],
    defaultVariant: 'comparison-table',
    defaultTrackId: 'lp_material_compare',
    interactive: false,
  },
  {
    type: 'reviews-grid',
    label: 'Verified Client Reviews',
    summary: 'Client testimonials with verified badges, bespoke piece citations, and optional link to full review gallery.',
    variants: LP_BLOCK_VARIANTS['reviews-grid'],
    defaultVariant: 'editorial-quotes',
    defaultTrackId: 'lp_reviews_grid',
    interactive: false,
  },
  {
    type: 'estimator-cta',
    label: 'Interactive Specification Estimator',
    summary: 'Controlled-props interactive metal, stone, and scale estimator that generates pre-filled studio quote links.',
    variants: LP_BLOCK_VARIANTS['estimator-cta'],
    defaultVariant: 'split-calculator',
    defaultTrackId: 'lp_estimator_section',
    interactive: true,
  },
  {
    type: 'faq-accordion',
    label: 'FAQ Accordion',
    summary: 'Accessible collapsible FAQ block answering 3D CAD approval, turnaround, hallmarking, and shipping questions.',
    variants: LP_BLOCK_VARIANTS['faq-accordion'],
    defaultVariant: 'clean-divider',
    defaultTrackId: 'lp_faq_section',
    interactive: true,
  },
  {
    type: 'closing-cta',
    label: 'Closing Conversion Band',
    summary: 'Document-flow final conversion section in Obsidian Atelier or Ivory Minimal finish with dual CTAs.',
    variants: LP_BLOCK_VARIANTS['closing-cta'],
    defaultVariant: 'obsidian-atelier',
    defaultTrackId: 'lp_closing_cta',
    interactive: false,
  },
  {
    type: 'product-item',
    label: 'Product Item Showcase',
    summary: 'Storefront-aligned jewelry product cards in responsive grid, featured spotlight gallery, or compact horizontal carousel with hover swap and optional live hydration.',
    variants: LP_BLOCK_VARIANTS['product-item'],
    defaultVariant: 'product-grid',
    defaultTrackId: 'lp_product_item',
    interactive: true,
  },
  {
    type: 'waterfall-showcase',
    label: 'Waterfall Visual Showcase',
    summary: 'Balanced multi-column Pinterest masonry or editorial mosaic with mixed photography and short videos, category filters, Load More pagination, and solid Lightbox.',
    variants: LP_BLOCK_VARIANTS['waterfall-showcase'],
    defaultVariant: 'pinterest-masonry',
    defaultTrackId: 'lp_waterfall_showcase',
    interactive: true,
  },
] as const

export const LP_RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'index',
  '404',
  '500',
  'api',
  'assets',
  'fonts',
  'images',
  '_astro',
  '_catalog',
])

export const LP_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
const UNSAFE_MARKUP_RE = /[<>]|(?:java|vb)script\s*:|data\s*:\s*text\/html|\bon\w+\s*=/i
const EXAMPLE_HOST_RE = /^https?:\/\/(?:[^/]+\.)?example\.(?:com|org|net)(?:\/|$)/i
const TRUSTED_MEDIA_HOSTS = new Set(['img.3654u.top', 'img.365d4u.com'])
const TRUSTED_VIDEO_HOSTS = new Set(['img.3654u.top', 'img.365d4u.com', 'media.365d4u.com'])

export function isSafeLpText(value: string): boolean {
  return !CONTROL_CHARS_RE.test(value) && !UNSAFE_MARKUP_RE.test(value)
}

export function isSafeLpHref(raw: string): boolean {
  const value = raw.trim()
  if (!value || CONTROL_CHARS_RE.test(value) || value.length > 512) return false
  if (/^(?:javascript|vbscript|data|file|http):/i.test(value)) return false
  if (EXAMPLE_HOST_RE.test(value)) return false
  if (value.startsWith('#')) {
    return /^#[a-z0-9][a-z0-9_-]{0,63}$/i.test(value)
  }
  if (value.startsWith('?')) {
    return /^\?[a-z0-9][a-z0-9_=&.%+-]{0,255}$/i.test(value)
  }
  if (value.startsWith('/')) {
    return !value.startsWith('//') && !/\s/.test(value)
  }
  if (value.startsWith('mailto:')) {
    return /^mailto:[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value)
  }
  if (value.startsWith('imessage:')) {
    return /^imessage:\+[1-9]\d{6,14}$/i.test(value)
  }
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' && !EXAMPLE_HOST_RE.test(parsed.href)
  } catch {
    return false
  }
}

export function isSafeLpMediaUrl(raw: string): boolean {
  const value = raw.trim()
  if (!value || CONTROL_CHARS_RE.test(value) || value.length > 512 || /\s/.test(value)) return false
  if ((value.startsWith('/_site/images/') || value.startsWith('/lp/images/')) && !value.includes('..')) {
    return /^\/(?:_site|lp)\/images\/[a-z0-9._/-]+\.(?:svg|png|jpe?g|webp|avif)$/i.test(value)
  }
  try {
    const parsed = new URL(value)
    return (
      parsed.protocol === 'https:' &&
      TRUSTED_MEDIA_HOSTS.has(parsed.host) &&
      !parsed.pathname.includes('..') &&
      /\.(?:svg|png|jpe?g|webp|avif)$/i.test(parsed.pathname)
    )
  } catch {
    return false
  }
}

export function isSafeLpVideoUrl(raw: string): boolean {
  const value = raw.trim()
  if (!value || CONTROL_CHARS_RE.test(value) || value.length > 512 || /\s/.test(value)) return false
  if ((value.startsWith('/_site/videos/') || value.startsWith('/lp/videos/')) && !value.includes('..')) {
    return /^\/(?:_site|lp)\/videos\/[a-z0-9._/-]+\.(?:mp4|webm)$/i.test(value)
  }
  try {
    const parsed = new URL(value)
    return (
      parsed.protocol === 'https:' &&
      TRUSTED_VIDEO_HOSTS.has(parsed.host) &&
      !parsed.pathname.includes('..') &&
      /\.(?:mp4|webm)$/i.test(parsed.pathname)
    )
  } catch {
    return false
  }
}

const safeText = (min: number, max: number) =>
  z.string().trim().min(min).max(max).refine(isSafeLpText, 'Unsafe characters or markup are not allowed')

export const lpHrefSchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine(isSafeLpHref, 'Invalid href: use a relative path (/...), query (?contact=1), safe anchor (#...), or HTTPS URL')

export const lpMediaUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine(
    isSafeLpMediaUrl,
    'Invalid media URL: use /_site/images/*, /_site/images/*, or trusted CDN (https://img.3654u.top/* or https://img.365d4u.com/*)',
  )

export const lpVideoUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine(
    isSafeLpVideoUrl,
    'Invalid video URL: use /_site/videos/*.mp4|webm, /lp/videos/*.mp4|webm, or trusted CDN (img.3654u.top, img.365d4u.com, media.365d4u.com)',
  )

const trackIdSchema = z.string().regex(/^[a-z][a-z0-9_-]{2,63}$/, 'Invalid trackId format')
const anchorIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Invalid anchor id')
const surfaceSchema = z.enum(['white', 'stone', 'obsidian'])

export const lpEventNameSchema = z.enum([
  'lead',
  'contact',
  'view_item',
  'add_to_wishlist',
  'open_contact_widget',
])

export const lpCtaSchema = z.strictObject({
  label: safeText(1, 80),
  href: lpHrefSchema,
  ctaId: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/, 'Invalid ctaId').optional(),
  event: lpEventNameSchema.optional(),
  placement: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/).optional(),
  channel: z.string().regex(/^[a-z][a-z0-9_-]{0,32}$/).optional(),
  productHandle: z.string().regex(/^[a-z0-9][\w.-]{0,127}$/i).optional(),
  trackId: trackIdSchema.optional(),
})
export type LpCtaConfig = z.infer<typeof lpCtaSchema>

const blockBase = {
  id: anchorIdSchema.optional(),
  trackId: trackIdSchema.optional(),
  surface: surfaceSchema.optional(),
}

// 1. Hero block
export const lpHeroBlockSchema = z.strictObject({
  ...blockBase,
  type: z.literal('hero'),
  variant: z.enum(LP_BLOCK_VARIANTS.hero).default('editorial-split'),
  eyebrow: safeText(1, 100),
  badgeStyle: z.enum(['pill', 'eyebrow']).default('eyebrow'),
  headline: safeText(1, 160),
  subheadline: safeText(1, 420),
  primaryCta: lpCtaSchema,
  secondaryCta: lpCtaSchema.optional(),
  footnote: safeText(1, 200).optional(),
  highlights: z
    .array(
      z.strictObject({
        value: safeText(1, 32),
        label: safeText(1, 60),
      }),
    )
    .min(1)
    .max(4)
    .optional(),
  media: z
    .strictObject({
      src: lpMediaUrlSchema,
      alt: safeText(1, 200),
      width: z.number().int().min(100).max(4096).default(800),
      height: z.number().int().min(100).max(4096).default(920),
      darkFrame: z.boolean().default(false),
      caption: safeText(1, 120).optional(),
      trackId: trackIdSchema.optional(),
    })
    .optional(),
})

// 2. Trust bar block
export const lpTrustBarBlockSchema = z.strictObject({
  ...blockBase,
  type: z.literal('trust-bar'),
  variant: z.enum(LP_BLOCK_VARIANTS['trust-bar']).default('inline-metrics'),
  ariaLabel: safeText(1, 120).default('Atelier Craftsmanship Metrics'),
  items: z
    .array(
      z.strictObject({
        value: safeText(1, 48),
        label: safeText(1, 120),
        detail: safeText(1, 140).optional(),
        badge: safeText(1, 32).optional(),
      }),
    )
    .min(2)
    .max(6),
})

// 3. Process steps block
export const lpProcessStepsBlockSchema = z.strictObject({
  ...blockBase,
  type: z.literal('process-steps'),
  variant: z.enum(LP_BLOCK_VARIANTS['process-steps']).default('four-step-grid'),
  eyebrow: safeText(1, 80).optional(),
  title: safeText(1, 140),
  subtitle: safeText(1, 320).optional(),
  steps: z
    .array(
      z.strictObject({
        step: safeText(1, 12),
        title: safeText(1, 80),
        summary: safeText(1, 320),
        duration: safeText(1, 40).optional(),
      }),
    )
    .min(2)
    .max(6),
})

// 4. Media gallery block
export const lpMediaGalleryItemSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  category: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/).optional(),
  categoryLabel: safeText(1, 48).optional(),
  title: safeText(1, 100),
  caption: safeText(1, 240),
  metaPrimary: safeText(1, 80),
  metaSecondary: safeText(1, 80).optional(),
  priceLabel: safeText(1, 48),
  imageUrl: lpMediaUrlSchema,
  imageAlt: safeText(1, 200).optional(),
  href: lpHrefSchema,
  ctaLabel: safeText(1, 40).default('Customize'),
  ctaId: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/).optional(),
  ctaEvent: lpEventNameSchema.default('lead'),
  placement: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/).default('pdp_custom_cta'),
  productHandle: z.string().regex(/^[a-z0-9][\w.-]{0,127}$/i).optional(),
  tall: z.boolean().default(false),
})
export type LpMediaGalleryItem = z.infer<typeof lpMediaGalleryItemSchema>

export const lpMediaGalleryBlockSchema = z.strictObject({
  ...blockBase,
  type: z.literal('media-gallery'),
  variant: z.enum(LP_BLOCK_VARIANTS['media-gallery']).default('filterable-lookbook'),
  eyebrow: safeText(1, 80).optional(),
  title: safeText(1, 140),
  subtitle: safeText(1, 320).optional(),
  headerCta: lpCtaSchema.optional(),
  enableFilters: z.boolean().default(false),
  filters: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/),
        label: safeText(1, 40),
      }),
    )
    .max(8)
    .optional(),
  countUnitLabel: safeText(1, 40).default('bespoke silhouettes'),
  items: z.array(lpMediaGalleryItemSchema).min(1).max(12),
})

// 5. Material compare block
export const lpMaterialCompareBlockSchema = z.strictObject({
  ...blockBase,
  type: z.literal('material-compare'),
  variant: z.enum(LP_BLOCK_VARIANTS['material-compare']).default('comparison-table'),
  eyebrow: safeText(1, 80).optional(),
  title: safeText(1, 140),
  subtitle: safeText(1, 320).optional(),
  items: z
    .array(
      z.strictObject({
        name: safeText(1, 80),
        badge: safeText(1, 32).optional(),
        featured: z.boolean().default(false),
        specs: z
          .array(
            z.strictObject({
              label: safeText(1, 48),
              value: safeText(1, 160),
            }),
          )
          .min(2)
          .max(6),
        startingPrice: safeText(1, 48),
        cta: lpCtaSchema.optional(),
      }),
    )
    .min(2)
    .max(4),
})

// 6. Reviews grid block
export const lpReviewsGridBlockSchema = z.strictObject({
  ...blockBase,
  type: z.literal('reviews-grid'),
  variant: z.enum(LP_BLOCK_VARIANTS['reviews-grid']).default('editorial-quotes'),
  eyebrow: safeText(1, 80).optional(),
  title: safeText(1, 140).optional(),
  headerLink: z
    .strictObject({
      label: safeText(1, 60),
      href: lpHrefSchema,
    })
    .optional(),
  reviews: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
        author: safeText(1, 60),
        location: safeText(1, 60),
        rating: z.number().int().min(1).max(5).default(5),
        piece: safeText(1, 120),
        quote: safeText(1, 480),
        verifiedLabel: safeText(1, 48).optional(),
      }),
    )
    .min(1)
    .max(6),
})

// 7. Estimator CTA block
export const lpEstimatorOptionSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/),
  label: safeText(1, 60),
  detail: safeText(1, 100),
  minUsd: z.number().int().min(0).max(200000),
  maxUsd: z.number().int().min(0).max(200000),
}).refine((opt) => opt.maxUsd >= opt.minUsd, 'maxUsd must be >= minUsd')
export type LpEstimatorOption = z.infer<typeof lpEstimatorOptionSchema>

export const lpEstimatorCtaBlockSchema = z.strictObject({
  ...blockBase,
  type: z.literal('estimator-cta'),
  variant: z.enum(LP_BLOCK_VARIANTS['estimator-cta']).default('split-calculator'),
  eyebrow: safeText(1, 80).default('Specification Reference'),
  title: safeText(1, 140),
  subtitle: safeText(1, 320).optional(),
  intent: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/).default('custom-pendant'),
  metalHeading: safeText(1, 48).default('1. Precious Metal'),
  stoneHeading: safeText(1, 48).default('2. Stone Setting'),
  sizeHeading: safeText(1, 48).default('3. Pendant Scale'),
  metals: z.array(lpEstimatorOptionSchema).min(2).max(4),
  stones: z.array(lpEstimatorOptionSchema).min(2).max(4),
  sizes: z.array(lpEstimatorOptionSchema).min(2).max(4),
  defaultMetalId: z.string().optional(),
  defaultStoneId: z.string().optional(),
  defaultSizeId: z.string().optional(),
  standardLeadTime: safeText(1, 40).default('12–18 Days'),
  extendedLeadTime: safeText(1, 40).default('16–22 Days'),
  guarantees: z.array(safeText(1, 140)).min(1).max(5),
  primaryCtaLabel: safeText(1, 60).default('Request Exact 3D Quote'),
  primaryCtaId: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/).default('pendant_estimator_quote'),
  secondaryCta: lpCtaSchema.optional(),
  disclaimer: safeText(1, 240).optional(),
})

// 8. FAQ accordion block
export const lpFaqAccordionBlockSchema = z.strictObject({
  ...blockBase,
  type: z.literal('faq-accordion'),
  variant: z.enum(LP_BLOCK_VARIANTS['faq-accordion']).default('clean-divider'),
  eyebrow: safeText(1, 80).optional(),
  title: safeText(1, 140),
  subtitle: safeText(1, 320).optional(),
  defaultOpenIndex: z.number().int().min(-1).max(20).default(0),
  items: z
    .array(
      z.strictObject({
        question: safeText(1, 200),
        answer: safeText(1, 800),
      }),
    )
    .min(1)
    .max(12),
})

// 9. Closing CTA block
export const lpClosingCtaBlockSchema = z.strictObject({
  ...blockBase,
  type: z.literal('closing-cta'),
  variant: z.enum(LP_BLOCK_VARIANTS['closing-cta']).default('obsidian-atelier'),
  eyebrow: safeText(1, 80).optional(),
  title: safeText(1, 160),
  subtitle: safeText(1, 320).optional(),
  primaryCta: lpCtaSchema,
  secondaryCta: lpCtaSchema.optional(),
  footnote: safeText(1, 200).optional(),
})

// 10. Product Item block
export const lpProductSwatchSchema = z.strictObject({
  label: safeText(1, 40),
  hex: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Swatch hex must be #RRGGBB'),
  active: z.boolean().default(false),
})
export type LpProductSwatch = z.infer<typeof lpProductSwatchSchema>

export const lpProductMediaSchema = z.strictObject({
  src: lpMediaUrlSchema,
  alt: safeText(1, 200),
  width: z.number().int().min(100).max(4096).optional(),
  height: z.number().int().min(100).max(4096).optional(),
})
export type LpProductMedia = z.infer<typeof lpProductMediaSchema>

export const lpProductItemCardSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
    productHandle: z.string().regex(/^[a-z0-9][\w.-]{0,127}$/i).optional(),
    category: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/).optional(),
    categoryLabel: safeText(1, 48).optional(),
    badge: safeText(1, 40).optional(),
    title: safeText(1, 140),
    subtitle: safeText(1, 240).optional(),
    image: lpProductMediaSchema,
    hoverImage: lpProductMediaSchema.optional(),
    videoUrl: lpVideoUrlSchema.optional(),
    videoDuration: safeText(1, 16).optional(),
    preferVideo: z.boolean().default(true),
    gallery: z.array(lpProductMediaSchema).max(8).optional(),
    priceUsd: z.number().min(0).max(500000).optional(),
    compareAtPriceUsd: z.number().min(0).max(500000).optional(),
    priceLabel: safeText(1, 64).optional(),
    showKlarnaHint: z.boolean().default(false),
    swatches: z.array(lpProductSwatchSchema).max(6).optional(),
    specs: z.array(safeText(1, 120)).max(5).optional(),
    rating: z.number().min(1).max(5).optional(),
    reviewCount: z.number().int().min(0).max(99999).optional(),
    primaryCta: lpCtaSchema,
    secondaryCta: lpCtaSchema.optional(),
  })
  .refine(
    (item) =>
      item.compareAtPriceUsd === undefined ||
      item.priceUsd === undefined ||
      item.compareAtPriceUsd >= item.priceUsd,
    {
      message: 'compareAtPriceUsd must be >= priceUsd',
      path: ['compareAtPriceUsd'],
    },
  )
export type LpProductItemCard = z.infer<typeof lpProductItemCardSchema>

export const lpProductItemBlockSchema = z.strictObject({
  ...blockBase,
  type: z.literal('product-item'),
  variant: z.enum(LP_BLOCK_VARIANTS['product-item']).default('product-grid'),
  eyebrow: safeText(1, 80).optional(),
  title: safeText(1, 140),
  subtitle: safeText(1, 320).optional(),
  headerCta: lpCtaSchema.optional(),
  columns: z.union([z.literal(2), z.literal(3), z.literal(4)]).default(4),
  enableFilters: z.boolean().default(false),
  filters: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/),
        label: safeText(1, 40),
      }),
    )
    .max(8)
    .optional(),
  hydrateLive: z.boolean().default(true),
  items: z.array(lpProductItemCardSchema).min(1).max(24),
})

// 11. Waterfall Showcase block
export const lpWaterfallAspectRatioSchema = z.enum(['portrait', 'tall', 'square', 'landscape', 'auto'])
export type LpWaterfallAspectRatio = z.infer<typeof lpWaterfallAspectRatioSchema>

export const lpWaterfallItemSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
    category: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/).optional(),
    categoryLabel: safeText(1, 48).optional(),
    mediaType: z.enum(['image', 'video']).default('image'),
    aspectRatio: lpWaterfallAspectRatioSchema.default('portrait'),
    image: lpProductMediaSchema,
    videoUrl: lpVideoUrlSchema.optional(),
    videoDuration: safeText(1, 16).optional(),
    gallery: z.array(lpProductMediaSchema).max(8).optional(),
    badge: safeText(1, 40).optional(),
    title: safeText(1, 120),
    subtitle: safeText(1, 240).optional(),
    meta: safeText(1, 120).optional(),
    priceLabel: safeText(1, 64).optional(),
    specs: z.array(safeText(1, 100)).max(5).optional(),
    cta: lpCtaSchema.optional(),
    secondaryCta: lpCtaSchema.optional(),
    productHandle: z.string().regex(/^[a-z0-9][\w.-]{0,127}$/i).optional(),
  })
  .refine((item) => item.mediaType !== 'video' || Boolean(item.videoUrl), {
    message: 'videoUrl is required when mediaType is video',
    path: ['videoUrl'],
  })
export type LpWaterfallItem = z.infer<typeof lpWaterfallItemSchema>

export const lpWaterfallShowcaseBlockSchema = z.strictObject({
  ...blockBase,
  type: z.literal('waterfall-showcase'),
  variant: z.enum(LP_BLOCK_VARIANTS['waterfall-showcase']).default('pinterest-masonry'),
  eyebrow: safeText(1, 80).optional(),
  title: safeText(1, 140),
  subtitle: safeText(1, 320).optional(),
  headerCta: lpCtaSchema.optional(),
  columns: z.union([z.literal(2), z.literal(3), z.literal(4)]).default(4),
  enableFilters: z.boolean().default(false),
  filters: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/),
        label: safeText(1, 40),
      }),
    )
    .max(8)
    .optional(),
  initialCount: z.number().int().min(1).max(36).default(8),
  loadMoreStep: z.number().int().min(1).max(16).default(8),
  loadMoreLabel: safeText(1, 48).default('Load More Pieces'),
  enableLightbox: z.boolean().default(true),
  items: z.array(lpWaterfallItemSchema).min(1).max(36),
})

export const lpBlockSchema = z.discriminatedUnion('type', [
  lpHeroBlockSchema,
  lpTrustBarBlockSchema,
  lpProcessStepsBlockSchema,
  lpMediaGalleryBlockSchema,
  lpMaterialCompareBlockSchema,
  lpReviewsGridBlockSchema,
  lpEstimatorCtaBlockSchema,
  lpFaqAccordionBlockSchema,
  lpClosingCtaBlockSchema,
  lpProductItemBlockSchema,
  lpWaterfallShowcaseBlockSchema,
])
export type LpBlock = z.infer<typeof lpBlockSchema>
export type LpHeroBlock = z.infer<typeof lpHeroBlockSchema>
export type LpTrustBarBlock = z.infer<typeof lpTrustBarBlockSchema>
export type LpProcessStepsBlock = z.infer<typeof lpProcessStepsBlockSchema>
export type LpMediaGalleryBlock = z.infer<typeof lpMediaGalleryBlockSchema>
export type LpMaterialCompareBlock = z.infer<typeof lpMaterialCompareBlockSchema>
export type LpReviewsGridBlock = z.infer<typeof lpReviewsGridBlockSchema>
export type LpEstimatorCtaBlock = z.infer<typeof lpEstimatorCtaBlockSchema>
export type LpFaqAccordionBlock = z.infer<typeof lpFaqAccordionBlockSchema>
export type LpClosingCtaBlock = z.infer<typeof lpClosingCtaBlockSchema>
export type LpProductItemBlock = z.infer<typeof lpProductItemBlockSchema>
export type LpWaterfallShowcaseBlock = z.infer<typeof lpWaterfallShowcaseBlockSchema>

export const lpPageShellSchema = z.strictObject({
  headerMode: z.enum(LP_HEADER_MODES).default('minimal'),
  headerTagline: safeText(1, 80).optional(),
  headerCtaLabel: safeText(1, 40).optional(),
  headerCtaHref: lpHrefSchema.optional(),
  showMessageUs: z.boolean().default(true),
})
export type LpPageShell = z.infer<typeof lpPageShellSchema>

export const lpPageSchema = z.strictObject({
  schemaVersion: z.literal(LP_PAGE_SCHEMA_VERSION).default(LP_PAGE_SCHEMA_VERSION),
  slug: z
    .string()
    .regex(LP_SLUG_RE, 'Slug must match ^[a-z0-9]+(?:-[a-z0-9]+)*$')
    .refine((value) => !LP_RESERVED_SLUGS.has(value), 'Reserved LP slug'),
  title: safeText(1, 140),
  description: safeText(1, 320),
  ogImage: lpMediaUrlSchema.default('/_site/images/pendant-crest.svg'),
  ogType: z.enum(['website', 'article']).default('website'),
  noindex: z.boolean().default(false),
  shell: lpPageShellSchema.prefault({}),
  blocks: z.array(lpBlockSchema).min(1, 'At least one block is required').max(16),
})
export type LpPageConfig = z.infer<typeof lpPageSchema>

export interface LpPageValidationIssue {
  path: string
  message: string
}

export function validateLpPageConfig(
  raw: unknown,
): { ok: true; data: LpPageConfig } | { ok: false; issues: LpPageValidationIssue[] } {
  const parsed = lpPageSchema.safeParse(raw)
  if (parsed.success) {
    return { ok: true, data: parsed.data }
  }
  return {
    ok: false,
    issues: parsed.error.issues.map((issue) => ({
      path: issue.path.length ? issue.path.join('.') : '$',
      message: issue.message,
    })),
  }
}
