import type { LpClosingCtaBlock } from '../../../../../packages/contracts/src/lp-blocks'

export const closingCtaPreviews: Record<LpClosingCtaBlock['variant'], LpClosingCtaBlock> = {
  'obsidian-atelier': {
    type: 'closing-cta',
    variant: 'obsidian-atelier',
    eyebrow: 'Private Custom Commission',
    title: 'Send Your Concept Today. Review Your 3D Pendant in 48 Hours.',
    subtitle:
      'Speak directly with a 365D4U studio specialist to lock metal purity, stone layout, and chain fit with transparent milestone photos.',
    primaryCta: {
      label: 'Start Custom Pendant Order',
      href: '/product-category/high-custom',
      ctaId: 'preview_closing_obsidian_primary',
      event: 'lead',
      placement: 'pdp_custom_cta',
      trackId: 'lp_primary_cta',
    },
    secondaryCta: {
      label: 'Message Our Atelier',
      href: '/contact?intent=custom-pendant',
      ctaId: 'preview_closing_obsidian_secondary',
      event: 'contact',
      placement: 'contact_page',
      channel: 'email',
      trackId: 'lp_secondary_cta',
    },
  },
  'ivory-minimal': {
    type: 'closing-cta',
    variant: 'ivory-minimal',
    eyebrow: 'One-on-One Ring Concierge',
    title: "Bring Your Inspiration Board. We'll Sculpt the Ring.",
    subtitle:
      'Share any reference pin, finger size, or engraving idea with our jewelers for a complimentary 3D feasibility check and clear quote.',
    primaryCta: {
      label: 'Start Custom Ring Brief',
      href: '/product-category/high-custom',
      ctaId: 'preview_closing_ivory_primary',
      event: 'lead',
      placement: 'pdp_custom_cta',
      trackId: 'lp_primary_cta',
    },
    secondaryCta: {
      label: 'Send Your Inspiration',
      href: '/contact?intent=custom-ring',
      ctaId: 'preview_closing_ivory_secondary',
      event: 'contact',
      placement: 'contact_page',
      channel: 'email',
      trackId: 'lp_secondary_cta',
    },
  },
}
