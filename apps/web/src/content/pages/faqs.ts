import { SITE_CONTACT_CONFIG } from './contact-config.ts'

export interface FaqItem {
  id: string
  question: string
  category: 'Custom Orders & Design' | 'Payment & Production' | 'Materials & Care'
  answerParagraphs: readonly string[]
  steps?: readonly {
    label: string
    detail: string
    subItems?: readonly string[]
  }[]
  bullets?: readonly string[]
  closingNote?: string
}

export const FAQ_OVERVIEW_PARAGRAPHS: readonly string[] = [
  'Upon placing your deposit for a custom order on our website, we start with a design. We can customize a piece based on almost any design, and we prefer that it be provided by you. However, if you do not have a specific design in mind, you can leave it to the design team at 365D4U to handle for free.',
  'When you have settled on an idea for your custom piece, we will handcraft a wax mold based on your design. After the wax creation process, we proceed to the gold / 925 sterling silver casting process. Once finished, we apply our signature hand detailing, smoothing, and diamond / moissanite setting processes until your piece meets our standards of quality.',
  'We can provide a GRA certificate, but we only match it if the customer requests it. Please inform us before shipping whether you need it.',
] as const

export const FAQ_ITEMS: readonly FaqItem[] = [
  {
    id: 'start-process',
    category: 'Custom Orders & Design',
    question: 'How can I start the custom jewelry process?',
    answerParagraphs: [
      `If you have your own design, you can DM our Instagram (${SITE_CONTACT_CONFIG.instagram.displayValue}), text us via iMessage / SMS (${SITE_CONTACT_CONFIG.imessageSms.displayValue}), or message us on WhatsApp (${SITE_CONTACT_CONFIG.whatsapp.displayValue}) to confirm the total price.`,
      'Once your quote is confirmed, we walk you through our milestone payment plan:',
    ],
    steps: [
      {
        label: 'First deposit ($100 to start)',
        detail:
          'You will receive the first design image for review within 3 days.',
      },
      {
        label: 'Second payment (20%)',
        detail:
          'Due after you confirm the first design picture. We create the 3D mock-up for your review within 4 days (required for the mold).',
      },
      {
        label: 'Third payment (30%)',
        detail: 'Due after you confirm the 3D mock-up. Production timeline:',
        subItems: [
          '4 days for the pendant mold to be finished;',
          'then 20 days for production to be finished.',
        ],
      },
      {
        label: 'Final payment & shipping',
        detail:
          'You will receive finished piece videos and diamond tester videos for confirmation. After confirming, you complete the final payment and we ship your order.',
      },
    ],
    closingNote:
      'During the process, you will receive updated progress videos every week.',
  },
  {
    id: 'design-and-crafting',
    category: 'Custom Orders & Design',
    question: 'Do I need to provide my own design, and how is each piece crafted?',
    answerParagraphs: [
      'We can craft a custom piece based on almost any design, and we prefer that you share a reference or idea. If you do not have a specific design in mind, our design team at 365D4U can create one for you for free once your deposit is placed.',
      'After you settle on your design, we handcraft a wax mold, cast the piece in gold or 925 sterling silver, and finish with hand detailing, smoothing, and diamond / moissanite stone setting until it meets our quality standards.',
    ],
  },
  {
    id: 'gra-certificate',
    category: 'Custom Orders & Design',
    question: 'Can I request a GRA certificate for my moissanite piece?',
    answerParagraphs: [
      'Yes. We can provide a GRA certificate, but we only match it upon customer request. Please let our team know before your order ships if you would like a GRA certificate included.',
    ],
  },
  {
    id: 'payment-methods',
    category: 'Payment & Production',
    question: 'How do I send payment for my order?',
    answerParagraphs: ['You can pay in full or choose an installment plan if one is offered for your order.'],
    bullets: [
      'PayPal, including Pay Later or Pay in 4 when available',
      'Apple Pay',
      'Credit card',
      'Debit card',
      'Western Union',
      'Installments with Klarna or Cash App Afterpay for eligible U.S. orders in USD',
    ],
    closingNote:
      'Check your payment options at checkout or ask us for a secure invoice link. Installment plans are subject to provider approval.',
  },
  {
    id: 'turnaround-time',
    category: 'Payment & Production',
    question: 'What is the usual turnaround time for a custom order?',
    answerParagraphs: [
      'The usual turnaround time for a custom order depends on what we are making for you and our current production queue at the time. Our usual turnaround time is 2–4 weeks, though it can take longer during holiday seasons.',
      'Once we start production for your piece, we will confirm the expected timeline with you directly.',
    ],
  },
  {
    id: 'gold-plating-durability',
    category: 'Materials & Care',
    question: 'What is your gold plating quality and durability?',
    answerParagraphs: [
      'There are various levels of quality when it comes to gold plating. Most of what you see on the market is not truly gold plated—it is plated with imitation gold, which often looks very dark and copper-toned.',
      'Our custom pieces are made with thick genuine gold plating: a real layer of 14k or 18k gold layered over 925 sterling silver. What you see and feel is real gold, so it looks like a solid real gold piece.',
      'Because we specialize in custom fine jewelry, guaranteeing quality and longevity is essential. We apply thicker plating along with extra Rhodium and an extra vacuum protective film. Sterling silver pieces last at least 1.5–2.5 years under normal use.',
    ],
  },
  {
    id: 'clean-custom-chains',
    category: 'Materials & Care',
    question: 'How should I clean custom chains and iced-out jewelry?',
    answerParagraphs: [
      'An ultrasonic cleaner is the best way to clean custom chains—you can visit a local jewelry shop to have it cleaned with an ultrasonic machine.',
      'At home, you can gently clean your jewelry under warm running water. Make sure to rinse thoroughly and wipe dry with a clean, soft cloth.',
    ],
  },
] as const

export function buildFaqJsonLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: FAQ_ITEMS.map((item) => {
      const parts: string[] = [...item.answerParagraphs]
      if (item.steps) {
        for (const step of item.steps) {
          parts.push(
            `${step.label}: ${step.detail}${step.subItems ? ` ${step.subItems.join(' ')}` : ''}`
          )
        }
      }
      if (item.bullets) {
        parts.push(item.bullets.join(', ') + '.')
      }
      if (item.closingNote) {
        parts.push(item.closingNote)
      }
      return {
        '@type': 'Question',
        name: item.question,
        acceptedAnswer: {
          '@type': 'Answer',
          text: parts.join(' '),
        },
      }
    }),
  }
}
