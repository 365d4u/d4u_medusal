import {
  LP_BLOCK_CATALOG,
  type LpBlock,
  type LpBlockCatalogEntry,
  type LpBlockType,
} from '../../../../packages/contracts/src/lp-blocks'
import { heroPreviews } from './hero/preview'
import { trustBarPreviews } from './trust-bar/preview'
import { processStepsPreviews } from './process-steps/preview'
import { mediaGalleryPreviews } from './media-gallery/preview'
import { materialComparePreviews } from './material-compare/preview'
import { reviewsGridPreviews } from './reviews-grid/preview'
import { estimatorCtaPreviews } from './estimator-cta/preview'
import { faqAccordionPreviews } from './faq-accordion/preview'
import { closingCtaPreviews } from './closing-cta/preview'
import { productItemPreviews } from './product-item/preview'
import { waterfallShowcasePreviews } from './waterfall-showcase/preview'

export interface LpBlockVariantEntry {
  readonly variant: string
  readonly description: string
  readonly preview: LpBlock
}

export interface LpBlockRegistryEntry extends LpBlockCatalogEntry {
  readonly variantEntries: readonly LpBlockVariantEntry[]
}

const VARIANT_DESCRIPTIONS: Record<string, string> = {
  'hero:editorial-split': 'Two-column editorial hero with headline, dual CTAs, optional stat strip, and framed artwork.',
  'hero:minimal-center': 'Centered high-fashion statement hero with champagne-gold pill eyebrow and balanced CTAs.',
  'hero:media-showcase': 'Obsidian dark showcase hero contrasting white primary CTA with framed atelier artwork.',
  'trust-bar:inline-metrics': 'Warm-stone horizontal 4-column metrics band with tabular-nums studio turnaround stats.',
  'trust-bar:atelier-badges': 'Bordered craftsmanship seal cards with champagne-gold tags and explanatory details.',
  'process-steps:four-step-grid': 'Four-column bespoke journey cards with obsidian step badges and optional timing pills.',
  'process-steps:numbered-list': 'Editorial horizontal timeline list with oversized champagne-gold step numerals.',
  'media-gallery:filterable-lookbook': 'Interactive category-filterable vertical lookbook with masonry cards and quick Customize CTAs.',
  'media-gallery:masonry-showcase': 'Structured 3-column commission showcase with square plates, material specs, and header CTA.',
  'material-compare:comparison-table': 'Side-by-side precious metal cards with obsidian featured highlight for the recommended alloy.',
  'material-compare:two-card-versus': 'Structured specification matrix table (responsive stacked cards on mobile) for direct alloy comparison.',
  'reviews-grid:editorial-quotes': 'Verified client testimonial cards with star ratings, verified pills, and bespoke piece citations.',
  'reviews-grid:compact-strip': 'Streamlined pull-quote strip accented with champagne-gold vertical hairlines.',
  'estimator-cta:split-calculator': 'Interactive 3-step metal/stone/scale configurator paired with live USD range and quote handoff.',
  'estimator-cta:compact-card': 'Compact pill-selector estimator with obsidian live-estimate bar for rapid conversion pages.',
  'faq-accordion:clean-divider': 'Centered single-column collapsible FAQ accordion with crisp warm-stone dividers.',
  'faq-accordion:two-column': 'Asymmetric editorial FAQ layout pairing left sticky-feel overview with right accordion stack.',
  'closing-cta:obsidian-atelier': 'Signature obsidian #0B0B0B closing band with champagne-gold eyebrow and high-contrast white CTA.',
  'closing-cta:ivory-minimal': 'Warm-stone #F7F6F3 minimal closing band bordered by #E7E2DA hairline with obsidian primary CTA.',
  'product-item:product-grid': 'Video-first storefront-aligned jewelry grid (2–4 cols desktop, crisp 2 cols at 393px): loads muted viewport-aware video when available, with static poster & hover fallback.',
  'product-item:featured-spotlight': 'Video-first hero single-piece spotlight playing live video on frame 0 with video + studio-still thumbnail switcher, solid expansion modal, finish swatches, and dual CTAs.',
  'product-item:compact-carousel': 'Video-first horizontal snap-scroll product strip with desktop navigation controls and zero outer overflow—demonstrated on obsidian #0B0B0B surface.',
  'waterfall-showcase:pinterest-masonry': 'Balanced no-jump staggered waterfall with viewport-preview video + photo cards, category filters, progressive Load More, and pure solid Lightbox.',
  'waterfall-showcase:editorial-mosaic': 'Frameless haute-joaillerie mosaic on obsidian #0B0B0B surface highlighting viewport-playing jewelry videos, photography, and solid Lightbox inspection.',
}

const PREVIEWS_BY_TYPE: Record<LpBlockType, Record<string, LpBlock>> = {
  hero: heroPreviews,
  'trust-bar': trustBarPreviews,
  'process-steps': processStepsPreviews,
  'media-gallery': mediaGalleryPreviews,
  'material-compare': materialComparePreviews,
  'reviews-grid': reviewsGridPreviews,
  'estimator-cta': estimatorCtaPreviews,
  'faq-accordion': faqAccordionPreviews,
  'closing-cta': closingCtaPreviews,
  'product-item': productItemPreviews,
  'waterfall-showcase': waterfallShowcasePreviews,
}

export const LP_BLOCK_REGISTRY: readonly LpBlockRegistryEntry[] = LP_BLOCK_CATALOG.map((entry) => {
  const previewMap = PREVIEWS_BY_TYPE[entry.type]
  return {
    ...entry,
    variantEntries: entry.variants.map((variant) => ({
      variant,
      description: VARIANT_DESCRIPTIONS[`${entry.type}:${variant}`] ?? `${entry.label} (${variant})`,
      preview: previewMap[variant]!,
    })),
  }
})
