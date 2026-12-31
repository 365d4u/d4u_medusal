import type { ReactNode } from 'react'

export type PaymentBrandBadgeId =
  | 'paypal'
  | 'apple-pay'
  | 'visa'
  | 'mastercard'
  | 'maestro'
  | 'amex'
  | 'jcb'
  | 'diners'
  | 'discover'
  | 'unionpay'
  | 'klarna'
  | 'afterpay'
  | 'ssl-secure'
  | 'secure-checkout'

export interface FooterPaymentBadgeItem {
  readonly id: PaymentBrandBadgeId
  readonly label: string
}

/**
 * Canonical footer payment & security badge strip (12 payment + 2 security = 14 vector badges),
 * aligned 1:1 with the main storefront SiteFooter.
 */
export const FOOTER_PAYMENT_BADGES: readonly FooterPaymentBadgeItem[] = [
  { id: 'paypal', label: 'PayPal' },
  { id: 'apple-pay', label: 'Apple Pay' },
  { id: 'visa', label: 'Visa' },
  { id: 'mastercard', label: 'Mastercard' },
  { id: 'maestro', label: 'Maestro' },
  { id: 'amex', label: 'American Express' },
  { id: 'jcb', label: 'JCB' },
  { id: 'diners', label: 'Diners Club International' },
  { id: 'discover', label: 'Discover' },
  { id: 'unionpay', label: 'UnionPay' },
  { id: 'klarna', label: 'Klarna' },
  { id: 'afterpay', label: 'Afterpay' },
  { id: 'ssl-secure', label: 'SSL Secure' },
  { id: 'secure-checkout', label: 'Secure Checkout' },
] as const

function renderBadgeSvgContent(id: PaymentBrandBadgeId): ReactNode {
  const lightBorder = 'rgba(255,255,255,0.16)'

  switch (id) {
    case 'paypal':
      return (
        <>
          <rect
            x="0.75"
            y="0.75"
            width="94.5"
            height="58.5"
            rx="7"
            fill="#FFFFFF"
            stroke={lightBorder}
            strokeWidth="1.5"
          />
          <path
            d="M39.2 12h12.2c6.7 0 11 3.3 10.1 9.8-.9 6.6-5.5 10.6-12.5 10.6h-4.7l-1.9 11.6h-7.8L39.2 12Z"
            fill="#003087"
          />
          <path
            d="M46.4 18.4h11.4c6.2 0 10.1 3.1 9.2 9.2-.9 6.2-5.2 9.9-11.8 9.9h-4.5l-1.8 10.5h-7.2l4.7-29.6Z"
            fill="#009CDE"
          />
          <path
            d="M46.4 18.4h11.1c2.2 0 4.1.4 5.5 1.2.1 1.4 0 2.9-.3 4.4-1 5.6-5.1 8.4-11.3 8.4h-4.7l-.5 3.1h-3.1l3.3-17.1Z"
            fill="#012169"
          />
        </>
      )

    case 'apple-pay':
      return (
        <>
          <rect
            x="0.75"
            y="0.75"
            width="94.5"
            height="58.5"
            rx="7"
            fill="#0B0B0B"
            stroke="rgba(255,255,255,0.28)"
            strokeWidth="1.5"
          />
          <path
            d="M27.7 21.8c.9-1.1 1.5-2.6 1.3-4.1-1.3.1-2.9.9-3.8 2-.8.9-1.5 2.5-1.3 3.9 1.5.1 2.9-.7 3.8-1.8Zm2.8 12.1c-.1-2.8 2.3-4.2 2.4-4.3-1.3-1.9-3.4-2.2-4.1-2.2-1.7-.2-3.4 1-4.3 1-.9 0-2.3-1-3.8-1-1.9 0-3.7 1.1-4.7 2.9-2 3.5-.5 8.7 1.4 11.5 1 1.4 2.1 3 3.6 2.9 1.5-.1 2-.9 3.8-.9 1.7 0 2.2.9 3.8.9 1.6 0 2.5-1.4 3.5-2.8 1.1-1.6 1.5-3.1 1.6-3.2-.1 0-3.1-1.2-3.2-4.8Z"
            fill="#FFFFFF"
          />
          <text
            x="38"
            y="38.5"
            fill="#FFFFFF"
            fontFamily="-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Helvetica Neue', Arial, sans-serif"
            fontSize="24"
            fontWeight="600"
            letterSpacing="-0.5"
          >
            Pay
          </text>
        </>
      )

    case 'visa':
      return (
        <>
          <rect
            x="0.75"
            y="0.75"
            width="94.5"
            height="58.5"
            rx="7"
            fill="#FFFFFF"
            stroke={lightBorder}
            strokeWidth="1.5"
          />
          <rect x="0.75" y="0.75" width="94.5" height="6" rx="3" fill="#1A1F71" />
          <rect x="0.75" y="53.25" width="94.5" height="6" rx="3" fill="#F7B600" />
          <text
            x="48"
            y="39"
            textAnchor="middle"
            fill="#1A1F71"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
            fontSize="26"
            fontWeight="900"
            fontStyle="italic"
            letterSpacing="0.8"
          >
            VISA
          </text>
        </>
      )

    case 'mastercard':
      return (
        <>
          <rect
            x="0.75"
            y="0.75"
            width="94.5"
            height="58.5"
            rx="7"
            fill="#FFFFFF"
            stroke={lightBorder}
            strokeWidth="1.5"
          />
          <circle cx="37.5" cy="30" r="17.5" fill="#EB001B" />
          <circle cx="58.5" cy="30" r="17.5" fill="#F79E1B" />
          <path
            d="M48 16.3a17.46 17.46 0 0 0 0 27.4 17.46 17.46 0 0 0 0-27.4Z"
            fill="#FF5F00"
          />
        </>
      )

    case 'maestro':
      return (
        <>
          <rect
            x="0.75"
            y="0.75"
            width="94.5"
            height="58.5"
            rx="7"
            fill="#FFFFFF"
            stroke={lightBorder}
            strokeWidth="1.5"
          />
          <circle cx="38.5" cy="24.5" r="14" fill="#EB001B" />
          <circle cx="57.5" cy="24.5" r="14" fill="#0099DF" />
          <path
            d="M48 14.2a13.95 13.95 0 0 0 0 20.6 13.95 13.95 0 0 0 0-20.6Z"
            fill="#7375CF"
          />
          <text
            x="48"
            y="50.5"
            textAnchor="middle"
            fill="#1B1B1B"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
            fontSize="11.5"
            fontWeight="700"
            letterSpacing="0.3"
          >
            maestro
          </text>
        </>
      )

    case 'amex':
      return (
        <>
          <rect
            x="0.75"
            y="0.75"
            width="94.5"
            height="58.5"
            rx="7"
            fill="#006FCF"
            stroke="#006FCF"
            strokeWidth="1.5"
          />
          <rect
            x="6"
            y="6"
            width="84"
            height="48"
            rx="4"
            fill="none"
            stroke="rgba(255,255,255,0.35)"
            strokeWidth="1.2"
          />
          <text
            x="48"
            y="37.5"
            textAnchor="middle"
            fill="#FFFFFF"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
            fontSize="21.5"
            fontWeight="900"
            letterSpacing="0.8"
          >
            AMEX
          </text>
        </>
      )

    case 'jcb':
      return (
        <>
          <rect
            x="0.75"
            y="0.75"
            width="94.5"
            height="58.5"
            rx="7"
            fill="#FFFFFF"
            stroke={lightBorder}
            strokeWidth="1.5"
          />
          <rect x="13" y="10" width="21.5" height="40" rx="5.5" fill="#0E4C96" />
          <rect x="37.25" y="10" width="21.5" height="40" rx="5.5" fill="#E30613" />
          <rect x="61.5" y="10" width="21.5" height="40" rx="5.5" fill="#007B40" />
          <text
            x="23.75"
            y="36.5"
            textAnchor="middle"
            fill="#FFFFFF"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
            fontSize="17"
            fontWeight="900"
          >
            J
          </text>
          <text
            x="48"
            y="36.5"
            textAnchor="middle"
            fill="#FFFFFF"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
            fontSize="17"
            fontWeight="900"
          >
            C
          </text>
          <text
            x="72.25"
            y="36.5"
            textAnchor="middle"
            fill="#FFFFFF"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
            fontSize="17"
            fontWeight="900"
          >
            B
          </text>
        </>
      )

    case 'diners':
      return (
        <>
          <rect
            x="0.75"
            y="0.75"
            width="94.5"
            height="58.5"
            rx="7"
            fill="#FFFFFF"
            stroke={lightBorder}
            strokeWidth="1.5"
          />
          <rect
            x="19"
            y="12"
            width="58"
            height="36"
            rx="18"
            fill="none"
            stroke="#0066A1"
            strokeWidth="2.4"
          />
          <circle cx="38" cy="30" r="15" fill="#0066A1" />
          <path d="M35.5 20.5a9.6 9.6 0 0 0 0 19v-19Z" fill="#FFFFFF" />
          <path d="M40.5 20.5a9.6 9.6 0 0 1 0 19v-19Z" fill="#FFFFFF" />
          <text
            x="64"
            y="29"
            textAnchor="middle"
            fill="#0066A1"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
            fontSize="8.5"
            fontWeight="800"
          >
            DINERS
          </text>
          <text
            x="64"
            y="38.5"
            textAnchor="middle"
            fill="#0066A1"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
            fontSize="8.5"
            fontWeight="700"
          >
            CLUB
          </text>
        </>
      )

    case 'discover':
      return (
        <>
          <rect
            x="0.75"
            y="0.75"
            width="94.5"
            height="58.5"
            rx="7"
            fill="#FFFFFF"
            stroke={lightBorder}
            strokeWidth="1.5"
          />
          <path
            d="M44 59.25h44.5a6.5 6.5 0 0 0 6.75-6.5V37.5C82 48.5 64.5 55.8 44 59.25Z"
            fill="#F47216"
          />
          <text
            x="10.5"
            y="34"
            fill="#111111"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
            fontSize="13.5"
            fontWeight="900"
            letterSpacing="0.3"
          >
            DISC
          </text>
          <circle cx="51.2" cy="29.1" r="5.3" fill="#F47216" />
          <text
            x="58"
            y="34"
            fill="#111111"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
            fontSize="13.5"
            fontWeight="900"
            letterSpacing="0.3"
          >
            VER
          </text>
        </>
      )

    case 'unionpay':
      return (
        <>
          <rect
            x="0.75"
            y="0.75"
            width="94.5"
            height="58.5"
            rx="7"
            fill="#FFFFFF"
            stroke={lightBorder}
            strokeWidth="1.5"
          />
          <path d="M16.5 12h24l-5.8 36h-24l5.8-36Z" fill="#E21836" />
          <path d="M38.5 12h24l-5.8 36h-24l5.8-36Z" fill="#00447C" />
          <path d="M60.5 12h24l-5.8 36h-24l5.8-36Z" fill="#007B84" />
          <text
            x="48"
            y="34.5"
            textAnchor="middle"
            fill="#FFFFFF"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
            fontSize="13"
            fontWeight="800"
            fontStyle="italic"
            letterSpacing="0.1"
          >
            UnionPay
          </text>
        </>
      )

    case 'klarna':
      return (
        <>
          <rect
            x="0.75"
            y="0.75"
            width="94.5"
            height="58.5"
            rx="7"
            fill="#FFB3C7"
            stroke="#FFB3C7"
            strokeWidth="1.5"
          />
          <text
            x="48"
            y="37.5"
            textAnchor="middle"
            fill="#0B0B0B"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
            fontSize="21.5"
            fontWeight="900"
            letterSpacing="-0.5"
          >
            Klarna.
          </text>
        </>
      )

    case 'afterpay':
      return (
        <>
          <rect
            x="0.75"
            y="0.75"
            width="94.5"
            height="58.5"
            rx="7"
            fill="#B2FCE4"
            stroke="#B2FCE4"
            strokeWidth="1.5"
          />
          <path
            d="M27.4 16.5 22.8 13.8c-1.7-1-3.8.2-3.8 2.2v.6c0 .4.2.8.6 1l2.1 1.2c.6.3.6 1.2 0 1.5l-2.1 1.2c-.4.2-.6.6-.6 1v.6c0 2 2.1 3.2 3.8 2.2l4.6-2.7c1.7-1 1.7-3.4 0-4.4Zm-1.7 3.1-3.2 1.9v-3.8l3.2 1.9Z"
            fill="#0B0B0B"
            transform="translate(55 4) scale(0.9)"
          />
          <text
            x="45"
            y="36.5"
            textAnchor="middle"
            fill="#0B0B0B"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
            fontSize="16.5"
            fontWeight="800"
            letterSpacing="-0.5"
          >
            afterpay
          </text>
        </>
      )

    case 'ssl-secure':
      return (
        <>
          <rect
            x="0.75"
            y="0.75"
            width="94.5"
            height="58.5"
            rx="7"
            fill="#181D26"
            stroke="rgba(255,255,255,0.22)"
            strokeWidth="1.5"
          />
          <rect x="13" y="27" width="16" height="13.5" rx="2.5" fill="#22C55E" />
          <path
            d="M16.5 27v-3.8a4.5 4.5 0 0 1 9 0V27"
            fill="none"
            stroke="#22C55E"
            strokeWidth="2.6"
            strokeLinecap="round"
          />
          <circle cx="21" cy="33.5" r="1.8" fill="#181D26" />
          <text
            x="36"
            y="29.5"
            fill="#FFFFFF"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
            fontSize="14.5"
            fontWeight="800"
            letterSpacing="0.8"
          >
            SSL
          </text>
          <text
            x="36"
            y="42"
            fill="#A3B1C6"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
            fontSize="9.5"
            fontWeight="700"
            letterSpacing="0.7"
          >
            SECURE
          </text>
        </>
      )

    case 'secure-checkout':
      return (
        <>
          <rect
            x="0.75"
            y="0.75"
            width="94.5"
            height="58.5"
            rx="7"
            fill="#181D26"
            stroke="rgba(255,255,255,0.22)"
            strokeWidth="1.5"
          />
          <path
            d="M21 15.5 30 19v8.5c0 6-3.8 11-9 13-5.2-2-9-7-9-13V19l9-3.5Z"
            fill="#22C55E"
          />
          <path
            d="m16.8 27.6 2.9 2.9 5.5-5.8"
            fill="none"
            stroke="#181D26"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <text
            x="35.5"
            y="29"
            fill="#FFFFFF"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
            fontSize="11.5"
            fontWeight="800"
            letterSpacing="0.4"
          >
            SECURE
          </text>
          <text
            x="35.5"
            y="41.5"
            fill="#A3B1C6"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
            fontSize="8.8"
            fontWeight="700"
            letterSpacing="0.35"
          >
            CHECKOUT
          </text>
        </>
      )
  }
}

export function PaymentBrandBadge({
  id,
  label,
}: {
  id: PaymentBrandBadgeId
  label: string
}) {
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-payment-badge={id}
      className="inline-flex shrink-0 overflow-hidden select-none align-middle w-[42px] h-[26px] md:w-[48px] md:h-[30px] rounded-[5px]"
    >
      <svg
        viewBox="0 0 96 60"
        className="block h-full w-full"
        aria-hidden="true"
        focusable="false"
      >
        {renderBadgeSvgContent(id)}
      </svg>
    </span>
  )
}
