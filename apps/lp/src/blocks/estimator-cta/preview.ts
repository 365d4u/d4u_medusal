import type { LpEstimatorCtaBlock } from '../../../../../packages/contracts/src/lp-blocks'

const baseEstimator: Omit<LpEstimatorCtaBlock, 'variant'> = {
  type: 'estimator-cta',
  eyebrow: 'Specification Reference',
  title: 'Estimate Your Custom Pendant Range',
  subtitle:
    'Select your preferred metal, stone grade, and scale to preview a typical studio reference range before starting your 3D CAD design.',
  intent: 'custom-pendant',
  metalHeading: '1. Precious Metal',
  stoneHeading: '2. Stone Setting',
  sizeHeading: '3. Pendant Scale',
  metals: [
    { id: 'silver925', label: '925 Sterling Silver', detail: 'Rhodium or 18K vermeil finish', minUsd: 480, maxUsd: 720 },
    { id: 'gold14k', label: '14K Solid Gold', detail: 'Yellow, White, or Rose · 585 Hallmark', minUsd: 1380, maxUsd: 2150 },
    { id: 'gold18k', label: '18K Solid Gold', detail: 'Rich luxury tone · 750 Hallmark', minUsd: 1920, maxUsd: 2980 },
  ],
  stones: [
    { id: 'moissanite', label: 'VVS1 Moissanite', detail: 'D-color diamond tester pass', minUsd: 220, maxUsd: 480 },
    { id: 'lab_diamond', label: 'Lab-Grown Diamond', detail: 'DEF VVS-VS certified melee', minUsd: 680, maxUsd: 1350 },
    { id: 'natural_diamond', label: 'Natural Diamond', detail: 'Hand-matched F-G VS/VVS', minUsd: 1450, maxUsd: 2850 },
  ],
  sizes: [
    { id: 'medium', label: '35 mm Daily', detail: 'Refined weight, pairs with 3–5mm chains', minUsd: 0, maxUsd: 120 },
    { id: 'statement', label: '50 mm Statement', detail: 'Signature silhouette, balanced bail', minUsd: 280, maxUsd: 520 },
    { id: 'oversized', label: '65 mm Showpiece', detail: 'Multi-level 3D sculptural depth', minUsd: 650, maxUsd: 1180 },
  ],
  defaultMetalId: 'gold14k',
  defaultStoneId: 'moissanite',
  defaultSizeId: 'statement',
  standardLeadTime: '12–18 Days',
  extendedLeadTime: '16–22 Days',
  guarantees: [
    'Includes 48-hour 3D CAD rendering & dimension check',
    'Custom bail sized to your exact chain width',
    'Insured worldwide express courier included',
  ],
  primaryCtaLabel: 'Request Exact 3D Quote',
  primaryCtaId: 'pendant_estimator_quote',
  secondaryCta: {
    label: 'Explore High Custom Collection',
    href: '/product-category/high-custom',
    ctaId: 'pendant_estimator_browse',
    event: 'view_item',
    placement: 'pdp_custom_cta',
    trackId: 'lp_secondary_cta',
  },
  disclaimer:
    'Indicative studio estimate. Exact quote confirmed after reviewing your artwork and final gram weight.',
}

export const estimatorCtaPreviews: Record<LpEstimatorCtaBlock['variant'], LpEstimatorCtaBlock> = {
  'split-calculator': {
    ...baseEstimator,
    variant: 'split-calculator',
  },
  'compact-card': {
    ...baseEstimator,
    variant: 'compact-card',
    title: 'Quick Bespoke Price Reference',
  },
}
