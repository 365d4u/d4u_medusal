import type { LpMaterialCompareBlock } from '../../../../../packages/contracts/src/lp-blocks'

const baseItems: LpMaterialCompareBlock['items'] = [
  {
    name: '18K Solid Gold (750)',
    featured: false,
    specs: [
      { label: 'Alloy Purity', value: '75.0% pure gold' },
      { label: 'Surface Finish', value: 'Deepest saturated luxury luster' },
      { label: 'Everyday Wear', value: 'Heirloom wear, naturally tarnish-free' },
      { label: 'Recommended For', value: 'Milestone signets & investment eternity bands' },
    ],
    startingPrice: 'From $1,640',
    cta: {
      label: 'Request Sample Quote',
      href: '/contact?intent=custom-ring&metal=18K',
      ctaId: 'preview_metal_18k',
      event: 'lead',
      placement: 'pdp_custom_quote',
      trackId: 'lp_secondary_cta',
    },
  },
  {
    name: '14K Solid Gold (585)',
    badge: 'Most Chosen',
    featured: true,
    specs: [
      { label: 'Alloy Purity', value: '58.5% pure gold' },
      { label: 'Surface Finish', value: 'Balanced warm brilliance' },
      { label: 'Everyday Wear', value: 'Highest everyday scratch resistance' },
      { label: 'Recommended For', value: 'Daily bespoke rings & heavy micro-pavé settings' },
    ],
    startingPrice: 'From $1,290',
    cta: {
      label: 'Request Sample Quote',
      href: '/contact?intent=custom-ring&metal=14K',
      ctaId: 'preview_metal_14k',
      event: 'lead',
      placement: 'pdp_custom_quote',
      trackId: 'lp_secondary_cta',
    },
  },
  {
    name: '925 Sterling Silver',
    featured: false,
    specs: [
      { label: 'Alloy Purity', value: '92.5% fine silver' },
      { label: 'Surface Finish', value: 'Mirror rhodium or heavy 18K vermeil' },
      { label: 'Everyday Wear', value: 'Solid weight with accessible custom entry' },
      { label: 'Recommended For', value: 'Sculptural statements & first-time prototypes' },
    ],
    startingPrice: 'From $580',
    cta: {
      label: 'Request Sample Quote',
      href: '/contact?intent=custom-ring&metal=925',
      ctaId: 'preview_metal_925',
      event: 'lead',
      placement: 'pdp_custom_quote',
      trackId: 'lp_secondary_cta',
    },
  },
]

export const materialComparePreviews: Record<LpMaterialCompareBlock['variant'], LpMaterialCompareBlock> = {
  'comparison-table': {
    type: 'material-compare',
    variant: 'comparison-table',
    eyebrow: 'Material Guide',
    title: 'Compare Bespoke Precious Metals',
    items: baseItems,
  },
  'two-card-versus': {
    type: 'material-compare',
    variant: 'two-card-versus',
    eyebrow: 'Purity Matrix',
    title: '14K vs 18K Solid Gold Side-by-Side',
    subtitle: 'Compare gold content, scratch resistance, and tone before locking your bench brief.',
    items: [baseItems[1]!, baseItems[0]!],
  },
}
