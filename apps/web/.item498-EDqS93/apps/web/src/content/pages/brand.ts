import {
  CONTACT_CHANNEL_DEFAULT_HELPERS,
  FLOATING_CONTACT_CHANNELS,
  PROTECTED_CONTACT_CONFIG,
  SITE_CONTACT_CONFIG,
  getFloatingContactLayoutMode,
  isFloatingContactListingPath,
  isFloatingContactProductPath,
  resolveFloatingContactLayoutMode,
  shouldShowFloatingContact,
  type ContactChannelDefinition,
  type FloatingContactLayoutMode,
  type SmsConsentLinkConfig,
} from './contact-config.ts'
import { VERIFIED_EDITORIAL_MEDIA } from './editorial-routes.ts'

export {
  CONTACT_CHANNEL_DEFAULT_HELPERS,
  FLOATING_CONTACT_CHANNELS,
  PROTECTED_CONTACT_CONFIG,
  SITE_CONTACT_CONFIG,
  getFloatingContactLayoutMode,
  isFloatingContactListingPath,
  isFloatingContactProductPath,
  resolveFloatingContactLayoutMode,
  shouldShowFloatingContact,
  type ContactChannelDefinition,
  type FloatingContactLayoutMode,
  type SmsConsentLinkConfig,
}

export interface ContactChannel {
  id: ContactChannelDefinition['id']
  label: string
  value: string
  href: string
  external?: boolean
  helper: string
}

export const CONTACT_CHANNELS: readonly ContactChannel[] = [
  {
    id: SITE_CONTACT_CONFIG.imessageSms.id,
    label: SITE_CONTACT_CONFIG.imessageSms.label,
    value: SITE_CONTACT_CONFIG.imessageSms.displayValue,
    href: SITE_CONTACT_CONFIG.imessageSms.href,
    helper: SITE_CONTACT_CONFIG.imessageSms.helper,
  },
  {
    id: SITE_CONTACT_CONFIG.whatsapp.id,
    label: 'WhatsApp Concierge',
    value: SITE_CONTACT_CONFIG.whatsapp.displayValue,
    href: SITE_CONTACT_CONFIG.whatsapp.href,
    external: SITE_CONTACT_CONFIG.whatsapp.external,
    helper: SITE_CONTACT_CONFIG.whatsapp.helper,
  },
  {
    id: SITE_CONTACT_CONFIG.call.id,
    label: SITE_CONTACT_CONFIG.call.shortLabel,
    value: SITE_CONTACT_CONFIG.call.displayValue,
    href: SITE_CONTACT_CONFIG.call.href,
    helper: SITE_CONTACT_CONFIG.call.helper,
  },
  {
    id: SITE_CONTACT_CONFIG.email.id,
    label: SITE_CONTACT_CONFIG.email.label,
    value: SITE_CONTACT_CONFIG.email.displayValue,
    href: SITE_CONTACT_CONFIG.email.href,
    helper: SITE_CONTACT_CONFIG.email.helper,
  },
  {
    id: SITE_CONTACT_CONFIG.instagram.id,
    label: SITE_CONTACT_CONFIG.instagram.label,
    value: SITE_CONTACT_CONFIG.instagram.displayValue,
    href: SITE_CONTACT_CONFIG.instagram.href,
    external: SITE_CONTACT_CONFIG.instagram.external,
    helper: SITE_CONTACT_CONFIG.instagram.helper,
  },
] as const

export interface ProcessStep {
  stepNumber: string
  title: string
  description: string
  phase: 'Consultation' | 'Design & Approval' | 'Atelier Craft' | 'Delivery'
}

export const CUSTOM_PROCESS_STEPS: readonly ProcessStep[] = [
  {
    stepNumber: '01',
    phase: 'Consultation',
    title: 'Submit your idea or reference image',
    description:
      'Send us your design idea, name, letters, numbers, logo, photo, or reference image.',
  },
  {
    stepNumber: '02',
    phase: 'Consultation',
    title: 'Get a quote',
    description:
      'We review your idea, material preference, stone choice, size, and design complexity before confirming the estimated price.',
  },
  {
    stepNumber: '03',
    phase: 'Design & Approval',
    title: 'Pay the first deposit',
    description:
      'A $100 first deposit starts the custom design process.',
  },
  {
    stepNumber: '04',
    phase: 'Design & Approval',
    title: 'Receive design preview',
    description:
      'We prepare the first design image for your review, usually within 3 days after the first deposit.',
  },
  {
    stepNumber: '05',
    phase: 'Design & Approval',
    title: 'Confirm 3D mock-up',
    description:
      'After you approve the design preview and make the next payment, we create a 3D mock-up for your confirmation.',
  },
  {
    stepNumber: '06',
    phase: 'Atelier Craft',
    title: 'Mold and production',
    description:
      'Once the 3D mock-up is confirmed, we move into mold making, casting, hand detailing, polishing, plating if applicable, and stone setting.',
  },
  {
    stepNumber: '07',
    phase: 'Atelier Craft',
    title: 'Receive production updates',
    description:
      'We send progress photos or videos during production so you can follow your custom piece as it is being made.',
  },
  {
    stepNumber: '08',
    phase: 'Atelier Craft',
    title: 'Final approval',
    description:
      'Before shipping, we send final photos or videos for your review and confirmation.',
  },
  {
    stepNumber: '09',
    phase: 'Delivery',
    title: 'Final payment',
    description:
      'After final approval, you complete the remaining balance before shipment.',
  },
  {
    stepNumber: '10',
    phase: 'Delivery',
    title: 'Shipping and after-sales support',
    description:
      'We ship your custom piece and continue to provide customer support for shipping questions, warranty service, and after-sales needs.',
  },
] as const

export interface PaymentPlanOption {
  id: string
  badge: string
  title: string
  summary: string
  steps: readonly string[]
  highlighted?: boolean
}

export const PROCESS_PAYMENT_PLANS: readonly PaymentPlanOption[] = [
  {
    id: 'standard-deposit',
    badge: 'Deposit Plan · Option 1',
    title: 'Standard Plan',
    summary:
      'Milestone-based payment schedule with full design preview and mold confirmation.',
    steps: [
      'Start with a $100 deposit — receive your design preview in 4 days.',
      'After design confirmation, pay 50% of the total price — 10 days for mold making, then 20 days for production.',
      'Final step: receive finished videos and diamond tester videos, pay the remaining balance, and we ship your order.',
    ],
  },
  {
    id: 'priority-deposit',
    badge: 'Deposit Plan · Option 2',
    title: 'Priority Plan (Faster)',
    summary:
      'Keep full design approval while accelerating studio production to 10 days.',
    highlighted: true,
    steps: [
      'Start with a $100 deposit — receive your design preview in 4 days.',
      'After design confirmation, pay the remaining full balance.',
      'Production is completed within 10 days.',
      'You receive finished videos and diamond tester videos for approval, then we ship immediately.',
    ],
  },
  {
    id: 'full-payment',
    badge: 'Express Direct',
    title: 'Full Payment',
    summary:
      'Fastest turnaround for clients who want production to begin immediately.',
    steps: [
      'No design preview required — production starts directly to save time.',
      'Production is completed within 10 business days (shipping time estimated around 1 week from our factory).',
      'You receive finished videos and diamond tester videos for approval, then we ship immediately.',
    ],
  },
] as const

export const CRAFTSMANSHIP_SETTING_SHOWCASE = [
  {
    name: 'Invisible Setting',
    src: VERIFIED_EDITORIAL_MEDIA.settingInvisible,
  },
  {
    name: 'Chandelier Setting',
    src: VERIFIED_EDITORIAL_MEDIA.settingChandelier,
  },
  {
    name: 'Enamel Setting',
    src: VERIFIED_EDITORIAL_MEDIA.settingEnamel,
  },
  {
    name: 'Galaxy Setting',
    src: VERIFIED_EDITORIAL_MEDIA.settingGalaxy,
  },
] as const

export const ABOUT_PILLARS = [
  {
    title: 'Quality Craftsmanship',
    description:
      'Wax modeling, precision casting, hand detailing, and professional stone setting carried out by experienced artisans.',
  },
  {
    title: 'Transparent Process',
    description:
      'Design previews, 3D mockups, weekly production updates, and diamond test videos shared for your confirmation at every stage.',
  },
  {
    title: 'Fair Pricing',
    description:
      'Materials and in-house labor optimized so meaningful, high-grade custom work remains genuinely accessible.',
  },
] as const

export const TRADE_IN_STEPS = [
  {
    number: '01',
    title: 'Return Previously Crafted 365D4U Custom Pieces',
    bullets: [
      'Valid for original single-item purchases or combined orders totaling over $500.',
      'Photos and videos must be provided before shipping for eligibility and credit confirmation.',
    ],
  },
  {
    number: '02',
    title: 'Receive $80 to $200 Credit Toward a New Custom Piece',
    bullets: [
      'Final credit depends on the condition of the returned item (excessive wear may reduce the amount).',
      'Credit can be used once only on a new custom piece over $800.',
    ],
  },
  {
    number: '03',
    title: 'Promotion & Gift Stacking Rules',
    bullets: [
      'Trade-in credits cannot be combined with other discount promotions.',
      'Can be combined with free stainless steel chain gifts.',
    ],
  },
] as const
