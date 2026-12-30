import type { LpFaqAccordionBlock } from '../../../../../packages/contracts/src/lp-blocks'

const baseItems: LpFaqAccordionBlock['items'] = [
  {
    question: 'How does the 3D CAD approval work before casting?',
    answer:
      'Within 48 hours of receiving your sketch, logo, or photo, our bench modelers deliver multi-angle 3D renders showing exact dimensions, bail clearance, and stone layout. You can request revisions until every proportion is signed off—production never starts without your written approval.',
  },
  {
    question: 'What is the full turnaround time from concept to delivery?',
    answer:
      'Most custom pieces are completed in 12 to 20 days after 3D CAD sign-off, depending on stone setting complexity. You receive workshop progress photos at wax, raw metal casting, and final polish milestones.',
  },
  {
    question: 'Are precious metals hallmarked and stones verified?',
    answer:
      'Yes. Every 14K (585) and 18K (750) solid gold commission is stamped and XRF-verified prior to dispatch. All VVS moissanite and diamond pavé settings undergo loupe inspection and thermal/optical verification before leaving the studio.',
  },
  {
    question: 'Is worldwide shipping insured and trackable?',
    answer:
      'Every bespoke order ships via express courier with full transit insurance and signature confirmation. You receive live tracking updates directly from our studio concierge.',
  },
]

export const faqAccordionPreviews: Record<LpFaqAccordionBlock['variant'], LpFaqAccordionBlock> = {
  'clean-divider': {
    type: 'faq-accordion',
    variant: 'clean-divider',
    eyebrow: 'Bespoke Questions',
    title: 'Before You Commission Your Piece',
    defaultOpenIndex: 0,
    items: baseItems,
  },
  'two-column': {
    type: 'faq-accordion',
    variant: 'two-column',
    eyebrow: 'Atelier FAQ',
    title: 'Everything You Need to Know',
    subtitle: 'Transparent process, certified materials, and insured express delivery.',
    defaultOpenIndex: 0,
    items: baseItems,
  },
}
