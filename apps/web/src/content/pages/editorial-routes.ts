export interface EditorialRouteSpec {
  path: `/${string}`
  category: 'service' | 'information' | 'blog' | 'compliance'
  title: string
}

export interface LegacyRedirectSpec {
  source: `/${string}`
  destination: `/${string}`
  permanent: true
}

/**
 * Complete registry of all static editorial, policy, process, brand, trade-in,
 * blog, and North American compliance routes implemented in Step 2B-2a.
 */
export const EDITORIAL_CANONICAL_ROUTES: readonly EditorialRouteSpec[] = [
  // Service column
  {
    path: '/refund_returns',
    category: 'service',
    title: 'Refund & Returns Policy',
  },
  {
    path: '/contact',
    category: 'service',
    title: 'Contact Us',
  },
  {
    path: '/faqs',
    category: 'service',
    title: 'Frequently Asked Questions',
  },
  {
    path: '/shipping-policy',
    category: 'service',
    title: 'Shipping Policy',
  },
  {
    path: '/custom-jewelry-process',
    category: 'service',
    title: 'Custom Jewelry Process',
  },
  {
    path: '/process-detail-page',
    category: 'service',
    title: 'Process & Payment Plan Details',
  },
  // Information column
  {
    path: '/about',
    category: 'information',
    title: 'About 365D4U | Custom365D',
  },
  {
    path: '/terms-conditions',
    category: 'information',
    title: 'Terms & Conditions',
  },
  {
    path: '/intellectual-property-rights',
    category: 'information',
    title: 'Intellectual Property Rights',
  },
  {
    path: '/privacy-policy',
    category: 'information',
    title: 'Privacy Policy',
  },
  {
    path: '/trade-in-program-for-returning-customers',
    category: 'information',
    title: 'Trade-In Program for Returning Customers',
  },
  // Blog index & canonical articles
  {
    path: '/blog',
    category: 'blog',
    title: 'Journal & Craftsmanship Blog',
  },
  {
    path: '/thats-wrong-moissanites-on-pendant-with-hollow-back-shine-better',
    category: 'blog',
    title: 'That’s WRONG ! Moissanites on Pendant with Hollow Back Shine Better??',
  },
  {
    path: '/paint-your-glory-with-canvas-champion-rings',
    category: 'blog',
    title: 'Paint Your Glory with Canvas Champion Rings',
  },
  {
    path: '/how-to-make-dental-impressions',
    category: 'blog',
    title: 'How to make dental impressions',
  },
  {
    path: '/a-better-solution-for-a-more-comfortable-and-secure-grillz-fit',
    category: 'blog',
    title: 'A Better Solution for a More Comfortable and Secure grillz Fit',
  },
  // Compliance
  {
    path: '/sms-consent',
    category: 'compliance',
    title: 'SMS Consent Policy',
  },
] as const

/**
 * Legacy slugs redirected permanently (HTTP 308) to their
 * canonical Next.js routes.
 */
export const EDITORIAL_LEGACY_REDIRECTS: readonly LegacyRedirectSpec[] = [
  {
    source: '/shipping-policy2',
    destination: '/shipping-policy',
    permanent: true,
  },
  {
    source: '/shipping-policy-page',
    destination: '/shipping-policy',
    permanent: true,
  },
  {
    source: '/paint-your-glory-with-canvas-champion-ri',
    destination: '/paint-your-glory-with-canvas-champion-rings',
    permanent: true,
  },
] as const

/**
 * Verified live R2 media assets (`img.3654u.top`) used across editorial,
 * brand craftsmanship, process, and blog cards.
 */
export const VERIFIED_EDITORIAL_MEDIA = {
  brandEmblem: 'https://img.3654u.top/c365/2025/09/20251022-101954-1.jpg',
  settingLab: 'https://img.3654u.top/c365/2025/11/20251103-181718.png',
  settingInvisible: 'https://img.3654u.top/c365/2025/11/20251103-181725.png',
  settingWoven: 'https://img.3654u.top/c365/2025/11/20251103-181728.png',
  settingHoneycomb: 'https://img.3654u.top/c365/2025/11/20251103-181730.png',
  settingMosaic: 'https://img.3654u.top/c365/2025/11/20251103-181733.png',
  settingChandelier: 'https://img.3654u.top/c365/2025/11/20251103-181736.png',
  settingEnamel: 'https://img.3654u.top/c365/2025/11/20251103-181738.png',
  settingGalaxy: 'https://img.3654u.top/c365/2025/11/20251103-181742.png',
  grillzFitMaterial: 'https://img.3654u.top/c365/2025/12/20260413-101129-scaled.jpg',
  grillzFitVideoStep3: 'https://img.3654u.top/c365/2026/04/output.mp4',
  grillzFitVideoStep4A: 'https://img.3654u.top/c365/2026/04/20260413-100116.mp4',
  grillzFitVideoStep4B: 'https://img.3654u.top/c365/2026/04/20260413-100125.mp4',
} as const
