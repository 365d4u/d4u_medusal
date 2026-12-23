// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import * as z from 'zod'
import { publicCdnAsset, UNSAFE_TEXT_RE } from './page-primitives'

export const safePlainText = (max: number) => z.string().trim().max(max)
  .refine(text => !UNSAFE_TEXT_RE.test(text), 'Plain text only, without markup, URLs or scripts')
  .meta({ not: { pattern: UNSAFE_TEXT_RE.source } })

function cdnUrl(extension: RegExp) {
  return z.string().max(1024).url().refine(raw => publicCdnAsset(raw,extension),
    'Expected a public 365D4U CDN asset').describe(
    'Public HTTPS asset on img.3654u.top or img.365d4u.com, no query, fragment, pending-* or medusa-private path. ' + extension)
}
export const CdnImageUrlSchema = cdnUrl(/\.(?:jpe?g|png|webp|avif)$/i)
export const CdnVideoUrlSchema = cdnUrl(/\.mp4$/i)

export const CATEGORY_PREVIEW_HEADERS = {
  internal: 'X-D4U-Category-Preview-Internal-Secret',
  session: 'X-D4U-Category-Preview-Session',
  expires: 'X-D4U-Category-Session-Expires-At',
} as const
export const CategoryHandleSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,120}$/)
export const CategoryMediaSlotSchema = z.enum(['banner-desktop','banner-mobile','banner-video-desktop','banner-video-mobile'])
const productHandle = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,159}$/)
const slug = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
export const RESERVED_SECTION_IDS = ['__proto__', 'constructor', 'prototype'] as const
const RESERVED_SECTION_ID_SET = new Set<string>(RESERVED_SECTION_IDS)
const SectionIdSchema = z
  .string()
  .regex(/^[a-z0-9_-]{2,40}$/)
  .refine(
    (id) => !RESERVED_SECTION_ID_SET.has(id) && !(id in Object.prototype),
    'Reserved prototype key is not allowed as an id'
  )
  .meta({ not: { enum: [...RESERVED_SECTION_IDS] } })

export const StorefrontActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }).strict(),
  z.object({ type: z.literal('category'), handle: CategoryHandleSchema }).strict(),
  z.object({ type: z.literal('product'), handle: productHandle }).strict(),
  z.object({ type: z.literal('shop_filter'), tag: slug.optional(), feed: z.enum(['fresh', 'flash', 'live']).optional() }).strict(),
  z.object({ type: z.literal('contact_drawer'), source: z.literal('category_banner').default('category_banner') }).strict(),
])

export const CategoryEntityPatchSchema = z.object({
  name: safePlainText(80).min(1).optional(),
  description: safePlainText(300).optional(),
  is_active: z.boolean().optional(),
}).strict()

export const CategorySeoSchema = z.object({
  meta_title: safePlainText(70).optional(),
  meta_description: safePlainText(160).optional(),
  og_image_url: CdnImageUrlSchema.optional(),
}).strict()

export const CategoryHeaderSchema = z.object({
  visible: z.boolean().default(true),
  display_title: safePlainText(60).optional(),
  alignment: z.enum(['left', 'center']).default('left'),
}).strict()

export const BannerSlideSchema = z.object({
  id: SectionIdSchema,
  desktop_image_url: CdnImageUrlSchema,
  mobile_image_url: CdnImageUrlSchema.optional(),
  desktop_video_url: CdnVideoUrlSchema.optional(),
  mobile_video_url: CdnVideoUrlSchema.optional(),
  alt: safePlainText(140).min(1),
  focal_point: z.enum(['center', 'top', 'bottom', 'left', 'right']).default('center'),
  action: StorefrontActionSchema.default({ type: 'none' }),
  overlay: z.object({
    enabled: z.boolean().default(false),
    tone: z.enum(['light_on_dark', 'dark_on_light']).default('light_on_dark'),
    position: z.enum(['bottom_left', 'bottom_center', 'center']).default('bottom_left'),
    headline: safePlainText(48).optional(),
    subline: safePlainText(80).optional(),
    cta_label: safePlainText(24).optional(),
  }).strict().default({ enabled: false, tone: 'light_on_dark', position: 'bottom_left' }),
}).strict()

export const CARD_STYLE_PRESETS = {
  atelier_default: {
    aspect_ratio: 'natural',
    surface: 'frameless',
    radius: 'md',
    title_lines: 1,
    media_behavior: { hover_secondary_image: true, cover_video_mode: 'autoplay_in_view' },
    visibility: {
      show_title: true, show_price: true, show_deposit_hint: true, show_compare_at: true,
      show_badges: true, show_rating: true, show_favorites: true, show_quote_cta: true,
    },
  },

  gallery_minimal: {
    aspect_ratio: 'natural',
    surface: 'frameless',
    radius: 'md',
    title_lines: 1,
    media_behavior: { hover_secondary_image: true, cover_video_mode: 'autoplay_in_view' },
    visibility: {
      show_title: true, show_price: false, show_deposit_hint: false, show_compare_at: false,
      show_badges: false, show_rating: false, show_favorites: false, show_quote_cta: false,
    },
  },

  editorial_bordered: {
    aspect_ratio: '4:5',
    surface: 'hairline',
    radius: 'lg',
    title_lines: 1,
    media_behavior: { hover_secondary_image: true, cover_video_mode: 'autoplay_in_view' },
    visibility: {
      show_title: true, show_price: true, show_deposit_hint: true, show_compare_at: true,
      show_badges: true, show_rating: false, show_favorites: true, show_quote_cta: true,
    },
  },

  compact_catalog: {
    aspect_ratio: '1:1',
    surface: 'frameless',
    radius: 'sm',
    title_lines: 2,
    media_behavior: { hover_secondary_image: true, cover_video_mode: 'hover_only' },
    visibility: {
      show_title: true, show_price: true, show_deposit_hint: false, show_compare_at: true,
      show_badges: true, show_rating: true, show_favorites: true, show_quote_cta: false,
    },
  },
} as const

export const ProductCardStyleSchema = z.object({
  preset: z.enum(['atelier_default', 'gallery_minimal', 'editorial_bordered', 'compact_catalog']).default('atelier_default'),
  aspect_ratio: z.enum(['natural', '1:1', '4:5', '3:4']).optional(),
  surface: z.enum(['frameless', 'hairline']).optional(),
  radius: z.enum(['none', 'sm', 'md', 'lg']).optional(),
  title_lines: z.union([z.literal(1), z.literal(2)]).optional(),
  media_behavior: z.object({
    hover_secondary_image: z.boolean().optional(),
    cover_video_mode: z.enum(['autoplay_in_view', 'hover_only', 'poster_only']).optional(),
  }).strict().optional(),
  visibility: z.object({
    show_title: z.boolean().optional(),
    show_price: z.boolean().optional(),
    show_deposit_hint: z.boolean().optional(),
    show_compare_at: z.boolean().optional(),
    show_badges: z.boolean().optional(),
    show_rating: z.boolean().optional(),
    show_favorites: z.boolean().optional(),
    show_quote_cta: z.boolean().optional(),
  }).strict().optional(),
}).strict()

export const ProductCardStylePatchSchema = ProductCardStyleSchema.partial().extend({
  preset: ProductCardStyleSchema.shape.preset.removeDefault().optional(),
})

export const HeroBannerSectionSchema = z.object({
  id: SectionIdSchema,
  type: z.literal('hero_banner'),
  width_mode: z.enum(['contained', 'full_bleed']).default('contained'),
  desktop_aspect: z.enum(['2000:888', '21:9', '16:6', '3:1']).default('2000:888'),
  mobile_aspect: z.enum(['1:1', '4:3', '4:5']).default('1:1'),
  autoplay_ms: z.number().int().min(0).max(12000).default(6000),
  slides: z.array(BannerSlideSchema).min(1).max(5),
}).strict()

export const SubCategoryPillsSectionSchema = z.object({
  id: SectionIdSchema,
  type: z.literal('sub_category_pills'),
  layout: z.enum(['wrap', 'horizontal_scroll']).default('horizontal_scroll'),
  show_counts: z.boolean().default(true),
  hide_empty: z.boolean().default(false),
  pinned_handles: z.array(CategoryHandleSchema).max(20).optional(),
}).strict()

export const FeaturedCarouselSectionSchema = z.object({
  id: SectionIdSchema,
  type: z.literal('featured_carousel'),
  title: safePlainText(60).optional(),
  view_all_action: StorefrontActionSchema.optional(),
  source: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('manual_handles'), handles: z.array(productHandle).min(1).max(16) }).strict(),
    z.object({ kind: z.literal('subcategory'), category_handle: CategoryHandleSchema }).strict(),
    z.object({ kind: z.literal('tag'), tag_slug: slug }).strict(),
    z.object({ kind: z.literal('collection'), collection_handle: CategoryHandleSchema }).strict(),
    z.object({ kind: z.literal('sort_top'), sort: z.enum(['popularity', 'date', 'rating']).default('popularity') }).strict(),
  ]),
  limit: z.number().int().min(4).max(16).default(8),
  card_ratio: z.enum(['4:5', '1:1', '3:4']).default('4:5'),
  card_style_override: ProductCardStylePatchSchema.optional(),
  deduplicate_in_main_grid: z.boolean().default(true),
}).strict()

export const ProductCollectionSectionSchema = z.object({
  id: SectionIdSchema,
  type: z.literal('product_collection'),
  layout_mode: z.enum(['waterfall', 'grid']).default('waterfall'),
  columns: z.object({
    mobile: z.union([z.literal(1), z.literal(2)]).default(2),
    tablet: z.union([z.literal(2), z.literal(3)]).default(3),
    desktop: z.union([z.literal(3), z.literal(4), z.literal(5)]).default(4),
  }).strict().default({ mobile: 2, tablet: 3, desktop: 4 }),
  density: z.enum(['compact', 'balanced', 'airy']).default('balanced'),
  page_size: z.number().int().min(12).max(48).default(24),
  pagination_mode: z.enum(['infinite_scroll', 'load_more_button']).default('infinite_scroll'),
}).strict()

export const FILTER_DIMENSION_KEYS = ['feeds','subcategories','tags','collections'] as const
export const FilterDimensionConfigSchema = z.object({
  key: z.enum(FILTER_DIMENSION_KEYS),
  enabled: z.boolean().default(true),
  label: safePlainText(32).optional(),
  collapsed_by_default: z.boolean().default(false),
  allow_tag_slugs: z.array(slug).max(30).optional(),
}).strict()

export const FilterConfigSchema = z.object({
  enabled: z.boolean().default(true),
  entry_mode: z.enum(['floating_pill', 'toolbar_button', 'both']).default('floating_pill'),
  show_piece_count: z.boolean().default(true),
  show_sort_dropdown: z.boolean().default(true),
  default_sort: z.enum(['menu_order', 'popularity', 'rating', 'date', 'price', 'price-desc']).default('menu_order'),
  allowed_sorts: z.array(z.enum(['menu_order', 'popularity', 'rating', 'date', 'price', 'price-desc'])).min(1).max(6)
    .default(['menu_order', 'popularity', 'rating', 'date', 'price', 'price-desc']),
  dimensions: z.array(FilterDimensionConfigSchema).max(4).default([
    { key: 'feeds', enabled: true, collapsed_by_default: false },
    { key: 'subcategories', enabled: true, collapsed_by_default: false },
    { key: 'tags', enabled: true, collapsed_by_default: false },
    { key: 'collections', enabled: true, collapsed_by_default: false },
  ]),
}).strict()

export const CategoryPageConfigV1 = z.object({
  schema_version: z.literal(1),
  seo: CategorySeoSchema.prefault({}),
  header: CategoryHeaderSchema.prefault({}),
  sections: z.array(z.discriminatedUnion('type', [
    HeroBannerSectionSchema, SubCategoryPillsSectionSchema, FeaturedCarouselSectionSchema, ProductCollectionSectionSchema,
  ])).min(1).max(8),
  filters: FilterConfigSchema.prefault({}),
  card_style: ProductCardStyleSchema.prefault({}),
}).strict().superRefine(({ sections, filters, card_style }, ctx) => {
  const error = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message })
  const unique = (values: string[], path: (string | number)[]) => {
    if (new Set(values).size !== values.length) error(path, 'Duplicate values')
  }
  unique(sections.map(s => s.id), ['sections'])
  sections.forEach((section, i) => {
    if (section.type === 'hero_banner') unique(section.slides.map(s => s.id), ['sections',i,'slides'])
    if (section.type === 'featured_carousel' && section.source.kind === 'manual_handles')
      unique(section.source.handles, ['sections',i,'source','handles'])
  })
  const main = sections.filter(s => s.type === 'product_collection')
  if (main.length !== 1) error(['sections'], 'Exactly one product_collection is required')
  const ratio = card_style.aspect_ratio ?? CARD_STYLE_PRESETS[card_style.preset].aspect_ratio
  if (main[0]?.layout_mode === 'grid' && ratio === 'natural')
    error(['card_style','aspect_ratio'], 'Grid requires a fixed aspect ratio')
  unique(filters.dimensions.map(d => d.key), ['filters','dimensions'])
  unique(filters.allowed_sorts, ['filters','allowed_sorts'])
  if (!filters.allowed_sorts.includes(filters.default_sort)) error(['filters','default_sort'], 'Sort is disabled')
  filters.dimensions.forEach((d, i) => {
    if (d.key !== 'tags' && d.allow_tag_slugs) error(['filters','dimensions',i], 'Only tags support allow_tag_slugs')
  })
})
export type CategoryPageConfigV1 = z.infer<typeof CategoryPageConfigV1>
export type CategoryEntityPatch = z.infer<typeof CategoryEntityPatchSchema>
export const defaultCategoryPage = () => CategoryPageConfigV1.parse({
  schema_version: 1, sections: [{ id: 'catalog', type: 'product_collection' }],
})

export function categoryPageJsonSchema() {
  const schema = z.toJSONSchema(CategoryPageConfigV1, { io: 'input' })
  return {
    ...schema,
    description: 'Unique section IDs. Grid requires a fixed aspect ratio. Default sort must be allowed.',
    if: { properties: { sections: { contains: {
      required: ['layout_mode'], properties: { layout_mode: { const: 'grid' } },
    } } } },
    then: {
      required: ['card_style'],
      properties: { card_style: {
        properties: { aspect_ratio: { not: { const: 'natural' } } },
        anyOf: [
          { required: ['aspect_ratio'] },
          { required: ['preset'], properties: { preset: { enum: ['editorial_bordered','compact_catalog'] } } },
        ],
      } },
    },
    properties: {
      ...schema.properties,
      sections: { ...(schema.properties?.sections as object), minContains: 1, maxContains: 1,
        contains: { properties: { type: { const: 'product_collection' } } } },
    },
  }
}
