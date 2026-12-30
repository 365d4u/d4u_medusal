import type { LpReviewsGridBlock } from '../../../../../packages/contracts/src/lp-blocks'

const baseReviews: LpReviewsGridBlock['reviews'] = [
  {
    id: 'rev_marcus_atl',
    author: 'Marcus T.',
    location: 'Atlanta, US',
    rating: 5,
    piece: '14K Solid Gold Custom Crest Pendant',
    quote:
      'Sent a rough sketch on Tuesday and had a photoreal 3D render by Thursday. The stone setting under natural light is cleaner than pieces I paid twice as much for locally.',
    verifiedLabel: 'Verified Bespoke Client',
  },
  {
    id: 'rev_elena_ldn',
    author: 'Elena R.',
    location: 'London, UK',
    rating: 5,
    piece: '18K Architectural Signet Ring',
    quote:
      'They adjusted the shank thickness twice during the 3D stage until the balance felt exact. Arrived hallmarked and insured ahead of our anniversary.',
    verifiedLabel: 'Verified Bespoke Client',
  },
  {
    id: 'rev_devon_tor',
    author: 'Devon K.',
    location: 'Toronto, CA',
    rating: 5,
    piece: 'Two-Tone Custom Nameplate Ring',
    quote:
      'Every milestone had real workshop photos—wax mold, raw casting, and final polish. Zero guesswork from deposit to insured delivery.',
    verifiedLabel: 'Verified Bespoke Client',
  },
]

export const reviewsGridPreviews: Record<LpReviewsGridBlock['variant'], LpReviewsGridBlock> = {
  'editorial-quotes': {
    type: 'reviews-grid',
    variant: 'editorial-quotes',
    eyebrow: 'Client Stories',
    title: 'Trusted by Collectors Worldwide',
    headerLink: {
      label: 'Read More Verified Reviews',
      href: '/customer-says',
    },
    reviews: baseReviews,
  },
  'compact-strip': {
    type: 'reviews-grid',
    variant: 'compact-strip',
    surface: 'white',
    reviews: baseReviews,
  },
}
