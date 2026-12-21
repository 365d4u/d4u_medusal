'use client'

import { Fragment, type ReactNode } from 'react'
import Link from 'next/link'
import {
  ArrowRight,
  ArrowUpRight,
  Clock,
  Mail,
  MessageCircle,
  MessageSquare,
  Phone,
} from 'lucide-react'
import { ContactLiveChatCard } from '@/components/chat/ContactLiveChatCard'
import { useIsCrispEnabled } from '@/components/chat/CrispChatProvider'
import { useContactChannels } from '@/components/contact/ContactChannelsProvider'
import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import { PROTECTED_CONTACT_CONFIG } from '@/content/pages/contact-config'
import { getResolvedChannelDefinition } from '@/lib/contact-channels'

function ContactChannelIcon({ id }: { id: string }) {
  if (id === 'email') return <Mail aria-hidden="true" className="h-5 w-5 text-[#0B0B0B]" />
  if (id === 'sms') {
    return <MessageSquare aria-hidden="true" className="h-5 w-5 text-[#0B0B0B]" />
  }
  if (id === 'whatsapp') {
    return <MessageCircle aria-hidden="true" className="h-5 w-5 text-[#0B0B0B]" />
  }
  if (id === 'phone') return <Phone aria-hidden="true" className="h-5 w-5 text-[#0B0B0B]" />
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-5 w-5 text-[#0B0B0B]"
    >
      <rect x="2.5" y="2.5" width="19" height="19" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.5" cy="6.5" r="0.75" fill="currentColor" stroke="none" />
    </svg>
  )
}

function getContactCardLabel(id: string, configuredLabel: string): string {
  if (id === 'whatsapp' && configuredLabel === 'WhatsApp') {
    return 'WhatsApp Concierge'
  }
  if (id === 'phone' && configuredLabel === 'Call Us') {
    return 'Phone Support'
  }
  return configuredLabel
}

function getCustom365dRowLabel(id: string, configuredLabel: string): string {
  if (id === 'email' && configuredLabel === 'Email Support') {
    return 'Order support'
  }
  if (id === 'phone' && configuredLabel === 'Call Us') {
    return 'Phone'
  }
  return configuredLabel
}

function joinClauses(parts: ReactNode[]): ReactNode {
  if (parts.length === 0) return null
  if (parts.length === 1) return parts[0]
  if (parts.length === 2) {
    return (
      <>
        {parts[0]} or {parts[1]}
      </>
    )
  }
  return (
    <>
      {parts.map((part, idx) => (
        <Fragment key={idx}>
          {idx > 0 ? (idx === parts.length - 1 ? ', or ' : ', ') : null}
          {part}
        </Fragment>
      ))}
    </>
  )
}

function isDefault247Hours(hoursDetail: string): boolean {
  return /24\s*hours/i.test(hoursDetail)
}

/**
 * Dynamic eyebrow on `/contact` bound to `support.concierge_title`.
 */
export function ContactConciergeEyebrow() {
  const { support } = useContactChannels()
  return <>{support.concierge_title}</>
}

/**
 * Dynamic `/contact` multi-channel grid in `surfaces.contact` order.
 * Preserves deterministic static SSR/no-JS fallback while honoring live visibility,
 * ordering, labels, and independent sticky SMS/WhatsApp pins post-hydration.
 */
export function ContactPageChannelGrid() {
  const contactChannels = useContactChannels()
  const isCrispEnabled = useIsCrispEnabled()

  const cards: ReactNode[] = []
  for (const id of contactChannels.surfaces.contact) {
    if (id === 'live_chat') {
      if (isCrispEnabled) {
        cards.push(<ContactLiveChatCard key="live_chat" />)
      }
      continue
    }
    const def = getResolvedChannelDefinition(contactChannels, id)
    if (!def) continue
    cards.push(
      <TrackedContactLink
        key={def.id}
        href={def.href}
        placement="contact_page"
        channel={def.id}
        pageType="contact"
        target={def.external ? '_blank' : undefined}
        rel={def.external ? 'noopener noreferrer' : undefined}
        data-contact-channel-id={def.id}
        data-testid={`contact-page-card-${def.id}`}
        className="group flex flex-col rounded-2xl border border-[#E5E5E5] bg-white p-6 no-underline hover:border-[#0B0B0B] hover:shadow-[0_6px_24px_rgba(0,0,0,0.05)] transition-all"
      >
        <div className="flex items-center justify-between gap-3">
          <span className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-[#E5E5E5] bg-[#F8F9FA]">
            <ContactChannelIcon id={def.id} />
          </span>
          <ArrowUpRight
            aria-hidden="true"
            className="h-4 w-4 text-[#737373] group-hover:text-[#0B0B0B] transition-colors"
          />
        </div>
        <p className="mt-5 mb-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
          {getContactCardLabel(def.id, def.label)}
        </p>
        <p className="m-0 text-[20px] font-semibold tracking-[-0.02em] text-[#0B0B0B] break-words tabular-nums">
          {def.displayValue}
        </p>
        <p className="mt-2.5 mb-0 text-[14px] leading-[1.6] text-[#595959]">
          {def.helper}
        </p>
      </TrackedContactLink>
    )
  }

  // Defensive fallback if an upstream misconfiguration empties every contact card
  if (cards.length === 0) {
    const fallbackEmail = PROTECTED_CONTACT_CONFIG.email
    cards.push(
      <TrackedContactLink
        key="fallback-email"
        href={fallbackEmail.href}
        placement="contact_page"
        channel="email"
        pageType="contact"
        data-testid="contact-page-card-fallback-email"
        className="group flex flex-col rounded-2xl border border-[#E5E5E5] bg-white p-6 no-underline hover:border-[#0B0B0B] hover:shadow-[0_6px_24px_rgba(0,0,0,0.05)] transition-all"
      >
        <div className="flex items-center justify-between gap-3">
          <span className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-[#E5E5E5] bg-[#F8F9FA]">
            <ContactChannelIcon id="email" />
          </span>
          <ArrowUpRight
            aria-hidden="true"
            className="h-4 w-4 text-[#737373] group-hover:text-[#0B0B0B] transition-colors"
          />
        </div>
        <p className="mt-5 mb-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
          {fallbackEmail.label}
        </p>
        <p className="m-0 text-[20px] font-semibold tracking-[-0.02em] text-[#0B0B0B] break-words">
          {fallbackEmail.displayValue}
        </p>
        <p className="mt-2.5 mb-0 text-[14px] leading-[1.6] text-[#595959]">
          {fallbackEmail.helper}
        </p>
      </TrackedContactLink>
    )
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
      {cards}
    </div>
  )
}

/**
 * Dynamic `/contact` support hours card bound to `support.*`.
 */
export function ContactPageSupportHoursCard() {
  const { support } = useContactChannels()
  return (
    <div
      data-testid="contact-support-hours-card"
      className="rounded-2xl border border-[#E5E5E5] bg-[#F8F9FA] p-6"
    >
      <div className="flex items-center gap-2.5 text-[#0B0B0B]">
        <Clock aria-hidden="true" className="h-5 w-5" />
        <h2 className="m-0 text-[17px] font-semibold tracking-[-0.015em]">
          {support.hours_label}
        </h2>
      </div>
      <p className="mt-3 mb-1.5 text-[15px] font-medium text-[#111111]">
        {support.hours_detail}
      </p>
      <p className="m-0 text-[14px] leading-[1.65] text-[#525252]">
        {support.response_time}
      </p>
    </div>
  )
}

/**
 * Dynamic `/custom365d` current Instagram handle card (keeps `@custom365d` historical card locked).
 */
export function Custom365dCurrentInstagramCard({
  focusRingClass,
  inlineLinkClass,
}: {
  focusRingClass: string
  inlineLinkClass: string
}) {
  const contactChannels = useContactChannels()
  const instagram = contactChannels.social.instagram

  return (
    <div className="min-w-0 rounded-xl border border-[#0b0b0b] bg-white px-[18px] py-[16px] md:px-[21px] md:py-[19px]">
      <span className="inline-block rounded-full bg-[#0b0b0b] px-[10px] py-[4px] text-[10px] font-bold uppercase tracking-[0.085em] leading-[1.45] text-white">
        Current account
      </span>
      {instagram ? (
        <>
          <div className="mt-[7px] md:mt-[10px] text-[19px] md:text-[21px] font-bold leading-[1.4] tracking-[-0.018em] text-[#0b0b0b]">
            <TrackedContactLink
              placement="custom365d_notice"
              channel="instagram"
              href={instagram.url}
              target="_blank"
              rel="noopener noreferrer"
              className={`inline-flex items-center gap-1 text-[#0b0b0b] no-underline hover:underline underline-offset-[3px] ${focusRingClass}`}
            >
              <span>{instagram.handle}</span>
              <ArrowUpRight
                aria-hidden="true"
                strokeWidth={1.7}
                className="h-[17px] w-[17px] shrink-0"
              />
            </TrackedContactLink>
          </div>
          <p className="mt-[4px] mb-0 text-[13.5px] leading-[1.6] text-[#5e5c58]">
            Message us about custom jewelry or share a design reference.
          </p>
        </>
      ) : (
        <>
          <div className="mt-[7px] md:mt-[10px] text-[19px] md:text-[21px] font-bold leading-[1.4] tracking-[-0.018em] text-[#0b0b0b]">
            365D4U Direct Support
          </div>
          <p className="mt-[4px] mb-0 text-[13.5px] leading-[1.6] text-[#5e5c58]">
            Reach our team directly via our{' '}
            <a href="#contact" className={inlineLinkClass}>
              customer care channels
            </a>{' '}
            below.
          </p>
        </>
      )}
    </div>
  )
}

/**
 * Dynamic `/custom365d` customer care channels table in `surfaces.custom365d` order.
 */
export function Custom365dCareChannelsList({
  focusRingClass,
}: {
  focusRingClass: string
}) {
  const contactChannels = useContactChannels()
  const rows = contactChannels.surfaces.custom365d
    .map((id) => getResolvedChannelDefinition(contactChannels, id))
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)

  if (rows.length === 0) {
    return (
      <div className="mt-[16px] rounded-xl border border-[#e5e2dc] bg-[#f7f6f3] px-[16px] py-[14px] md:px-[20px] text-[14px] text-[#343438]">
        Visit our{' '}
        <Link
          href="/contact"
          prefetch={false}
          className={`font-semibold text-[#0b0b0b] underline underline-offset-[3px] ${focusRingClass}`}
        >
          Contact page
        </Link>{' '}
        for active support options.
      </div>
    )
  }

  return (
    <dl
      data-testid="custom365d-care-channels"
      className="mt-[16px] mb-0 rounded-xl border border-[#e5e2dc] bg-white overflow-hidden divide-y divide-[#e5e2dc]"
    >
      {rows.map((channel) => (
        <div
          key={channel.id}
          data-contact-channel-id={channel.id}
          className="first:bg-[#f7f6f3] px-[16px] py-[13px] md:px-[20px] md:py-[14px] grid grid-cols-[1fr_auto] md:grid-cols-[1fr_1.35fr] max-[365px]:grid-cols-1 gap-[10px] md:gap-[14px] max-[365px]:gap-[2px] items-baseline"
        >
          <dt className="font-medium text-[13px] md:text-[14px] text-[#343438] max-[365px]:text-[#5e5c58]">
            {getCustom365dRowLabel(channel.id, channel.label)}
          </dt>
          <dd className="m-0 text-[13px] md:text-[14px] font-semibold text-[#0b0b0b]">
            <TrackedContactLink
              placement="custom365d_notice"
              channel={channel.id}
              href={channel.href}
              target={channel.external ? '_blank' : undefined}
              rel={channel.external ? 'noopener noreferrer' : undefined}
              className={`inline-flex items-center gap-[6px] min-h-[44px] -my-[11px] text-[#0b0b0b] no-underline hover:underline underline-offset-[3px] tabular-nums ${focusRingClass}`}
            >
              <span>{channel.displayValue}</span>
              {channel.id === 'email' ? (
                <Mail
                  aria-hidden="true"
                  strokeWidth={1.7}
                  className="h-[14px] w-[14px] shrink-0"
                />
              ) : (
                <ArrowUpRight
                  aria-hidden="true"
                  strokeWidth={1.7}
                  className="h-[14px] w-[14px] shrink-0"
                />
              )}
            </TrackedContactLink>
          </dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * Dynamic `/custom365d` first FAQ answer ("How can I check on my custom order?").
 */
export function Custom365dOrderCheckAnswer({
  inlineLinkClass,
}: {
  inlineLinkClass: string
}) {
  const contactChannels = useContactChannels()
  const email = contactChannels.email

  if (email) {
    return (
      <p className="m-0 px-[15px] md:px-[19px] pb-[17px] text-[14px] leading-[1.6] text-[#343438] [text-wrap:pretty] [overflow-wrap:anywhere]">
        Email{' '}
        <TrackedContactLink
          placement="custom365d_notice"
          channel="email"
          href={email.href}
          className={inlineLinkClass}
        >
          {email.address}
        </TrackedContactLink>{' '}
        with your order number or design reference. We’ll check how far along your
        piece is and let you know what comes next.
      </p>
    )
  }

  return (
    <p className="m-0 px-[15px] md:px-[19px] pb-[17px] text-[14px] leading-[1.6] text-[#343438] [text-wrap:pretty] [overflow-wrap:anywhere]">
      Reach our team via our{' '}
      <Link href="/contact" prefetch={false} className={inlineLinkClass}>
        Contact page
      </Link>{' '}
      with your order number or design reference. We’ll check how far along your
      piece is and let you know what comes next.
    </p>
  )
}

/**
 * Dynamic `/custom365d` bottom email CTA button (omitted cleanly if email is hidden).
 */
export function Custom365dBottomEmailCta({
  primaryButtonClass,
}: {
  primaryButtonClass: string
}) {
  const { email } = useContactChannels()
  if (!email) return null
  return (
    <TrackedContactLink
      placement="custom365d_notice"
      channel="email"
      href={email.href}
      className={primaryButtonClass}
    >
      <Mail
        aria-hidden="true"
        strokeWidth={1.7}
        className="h-4 w-4 shrink-0"
      />
      <span>Email support</span>
    </TrackedContactLink>
  )
}

/**
 * Dynamic `/faqs` "How can I start the custom jewelry process?" intro paragraph,
 * bound directly to the same live snapshot & sticky pins as the links below it
 * so visible copy never contradicts rotated/hidden channels.
 */
export function FaqStartProcessIntro() {
  const contactChannels = useContactChannels()
  const clauses: ReactNode[] = []

  if (contactChannels.social.instagram) {
    clauses.push(
      `DM our Instagram (${contactChannels.social.instagram.handle})`
    )
  }
  if (contactChannels.sms) {
    clauses.push(
      `text us via ${contactChannels.sms.publicLabel} (${contactChannels.sms.display})`
    )
  }
  if (contactChannels.whatsapp) {
    clauses.push(
      `message us on ${contactChannels.whatsapp.publicLabel} (${contactChannels.whatsapp.display})`
    )
  }

  if (clauses.length === 0) {
    if (contactChannels.email) {
      return (
        <p data-testid="faq-start-process-intro" className="m-0">
          If you have your own design, email us at {contactChannels.email.address} or
          reach out through our{' '}
          <Link
            href="/contact"
            prefetch={false}
            className="font-medium text-[#0B0B0B] underline underline-offset-4"
          >
            Contact page
          </Link>{' '}
          to confirm the total price.
        </p>
      )
    }
    return (
      <p data-testid="faq-start-process-intro" className="m-0">
        If you have your own design, reach out through our{' '}
        <Link
          href="/contact"
          prefetch={false}
          className="font-medium text-[#0B0B0B] underline underline-offset-4"
        >
          Contact page
        </Link>{' '}
        to confirm the total price.
      </p>
    )
  }

  return (
    <p data-testid="faq-start-process-intro" className="m-0">
      If you have your own design, you can {joinClauses(clauses)} to confirm the
      total price.
    </p>
  )
}

/**
 * Dynamic `/faqs` "start-process" outbound links row with clean dynamic separators.
 */
export function FaqStartProcessLinks() {
  const contactChannels = useContactChannels()
  const items: ReactNode[] = []

  if (contactChannels.social.instagram) {
    items.push(
      <TrackedContactLink
        key="instagram"
        placement="faq"
        channel="instagram"
        href={contactChannels.social.instagram.url}
        target="_blank"
        rel="noopener noreferrer"
        className="font-medium text-[#0B0B0B] underline underline-offset-4"
      >
        Instagram {contactChannels.social.instagram.handle}
      </TrackedContactLink>
    )
  }
  if (contactChannels.sms) {
    items.push(
      <TrackedContactLink
        key="sms"
        placement="faq"
        channel="sms"
        href={contactChannels.sms.href}
        className="font-medium text-[#0B0B0B] underline underline-offset-4 tabular-nums"
      >
        {contactChannels.sms.publicLabel} {contactChannels.sms.display}
      </TrackedContactLink>
    )
  }
  if (contactChannels.whatsapp) {
    items.push(
      <TrackedContactLink
        key="whatsapp"
        placement="faq"
        channel="whatsapp"
        href={contactChannels.whatsapp.href}
        target="_blank"
        rel="noopener noreferrer"
        className="font-medium text-[#0B0B0B] underline underline-offset-4 tabular-nums"
      >
        {contactChannels.whatsapp.publicLabel} {contactChannels.whatsapp.display}
      </TrackedContactLink>
    )
  }

  items.push(
    <Link
      key="process"
      href="/custom-jewelry-process"
      prefetch={false}
      className="font-medium text-[#0B0B0B] underline underline-offset-4"
    >
      Full 10-step process →
    </Link>
  )

  return (
    <div
      data-testid="faq-start-process-links"
      className="pt-2 flex flex-wrap gap-3 text-[13px]"
    >
      {items.map((node, idx) => (
        <Fragment key={idx}>
          {idx > 0 ? <span className="text-[#CCCCCC]">·</span> : null}
          {node}
        </Fragment>
      ))}
    </div>
  )
}

/**
 * Dynamic `/custom-jewelry-process` direct contact sentence rebuilding clauses
 * and separators cleanly from currently enabled channels.
 */
export function CustomProcessContactParagraph() {
  const contactChannels = useContactChannels()
  const clauses: ReactNode[] = []

  if (contactChannels.sms) {
    clauses.push(
      <Fragment key="sms">
        via {contactChannels.sms.publicLabel} at{' '}
        <TrackedContactLink
          placement="custom_process"
          channel="sms"
          href={contactChannels.sms.href}
          className="font-medium text-[#0B0B0B] underline underline-offset-4 tabular-nums"
        >
          {contactChannels.sms.display}
        </TrackedContactLink>
      </Fragment>
    )
  }
  if (contactChannels.whatsapp) {
    clauses.push(
      <Fragment key="whatsapp">
        on {contactChannels.whatsapp.publicLabel} at{' '}
        <TrackedContactLink
          placement="custom_process"
          channel="whatsapp"
          href={contactChannels.whatsapp.href}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-[#0B0B0B] underline underline-offset-4 tabular-nums"
        >
          {contactChannels.whatsapp.display}
        </TrackedContactLink>
      </Fragment>
    )
  }
  if (contactChannels.email) {
    clauses.push(
      <Fragment key="email">
        email{' '}
        <TrackedContactLink
          placement="custom_process"
          channel="email"
          href={contactChannels.email.href}
          className="font-medium text-[#0B0B0B] underline underline-offset-4"
        >
          {contactChannels.email.address}
        </TrackedContactLink>
      </Fragment>
    )
  }

  if (clauses.length === 0) {
    return (
      <p data-testid="custom-process-contact-clause" className="m-0">
        Reach us directly through our{' '}
        <Link
          href="/contact"
          prefetch={false}
          className="font-medium text-[#0B0B0B] underline underline-offset-4"
        >
          Contact page
        </Link>
        .
      </p>
    )
  }

  return (
    <p data-testid="custom-process-contact-clause" className="m-0">
      Reach us directly {joinClauses(clauses)}.
    </p>
  )
}

/**
 * Dynamic `/custom-jewelry-process` warranty support note (warranty length locked, hours dynamic).
 */
export function CustomProcessWarrantyNote() {
  const { support } = useContactChannels()
  return (
    <>
      {isDefault247Hours(support.hours_detail)
        ? 'Backed by 24/7 after-sales support'
        : `Backed by ${support.concierge_title}`}
    </>
  )
}

/**
 * Dynamic `/trade-in-program-for-returning-customers` CTA actions.
 */
export function TradeInContactButtons() {
  const contactChannels = useContactChannels()

  return (
    <div data-testid="trade-in-contact-actions" className="flex flex-wrap gap-3">
      <Link
        href="/contact"
        prefetch={false}
        className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-2.5 text-[14px] font-semibold text-[#0B0B0B] no-underline hover:bg-[#F2F2F2] transition-colors"
      >
        <span>Check Eligibility</span>
        <ArrowRight aria-hidden="true" className="h-4 w-4" />
      </Link>
      {contactChannels.sms ? (
        <TrackedContactLink
          placement="trade_in"
          channel="sms"
          href={contactChannels.sms.href}
          className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/5 px-5 py-2.5 text-[14px] font-medium text-white no-underline hover:bg-white/10 transition-colors tabular-nums"
        >
          <MessageCircle aria-hidden="true" className="h-4 w-4" />
          <span>
            {contactChannels.sms.publicLabel} {contactChannels.sms.display}
          </span>
        </TrackedContactLink>
      ) : null}
      {contactChannels.whatsapp ? (
        <TrackedContactLink
          placement="trade_in"
          channel="whatsapp"
          href={contactChannels.whatsapp.href}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/5 px-5 py-2.5 text-[14px] font-medium text-white no-underline hover:bg-white/10 transition-colors tabular-nums"
        >
          <MessageCircle aria-hidden="true" className="h-4 w-4" />
          <span>
            {contactChannels.whatsapp.publicLabel} {contactChannels.whatsapp.display}
          </span>
        </TrackedContactLink>
      ) : null}
      {contactChannels.email ? (
        <TrackedContactLink
          placement="trade_in"
          channel="email"
          href={contactChannels.email.href}
          className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/5 px-5 py-2.5 text-[14px] font-medium text-white no-underline hover:bg-white/10 transition-colors"
        >
          <Mail aria-hidden="true" className="h-4 w-4" />
          <span>{contactChannels.email.address}</span>
        </TrackedContactLink>
      ) : null}
    </div>
  )
}

/**
 * Dynamic `/about` order support email clause (business facts remain static).
 */
export function AboutOrderSupportEmailClause() {
  const { email } = useContactChannels()
  if (email) {
    return (
      <>
        For help with an order, email{' '}
        <TrackedContactLink
          placement="about"
          channel="email"
          href={email.href}
          className="underline"
        >
          {email.address}
        </TrackedContactLink>
        .
      </>
    )
  }
  return (
    <>
      For help with an order, visit our{' '}
      <Link href="/contact" prefetch={false} className="underline">
        Contact page
      </Link>
      .
    </>
  )
}

/**
 * Dynamic `/about` warranty card note (1.5 Years warranty stays locked, support hours dynamic).
 */
export function AboutWarrantyHighlightNote() {
  const { support } = useContactChannels()
  return (
    <>
      {isDefault247Hours(support.hours_detail)
        ? 'Backed by 24/7 North American client support'
        : `Backed by ${support.concierge_title}`}
    </>
  )
}

/**
 * Dynamic bottom concierge help strip for `EditorialPageShell` (keeps parent shell Server-compatible).
 */
export function EditorialConciergeHelpStrip({
  containerClass,
}: {
  containerClass: string
}) {
  const contactChannels = useContactChannels()
  const { email, support } = contactChannels
  const hoursSentence = support.hours_detail.endsWith('.')
    ? support.hours_detail
    : `${support.hours_detail}.`

  return (
    <section
      aria-label="Concierge Support"
      data-testid="editorial-concierge-help-strip"
      className="border-t border-[#E5E5E5] bg-[#F8F9FA]"
    >
      <div className={`mx-auto ${containerClass} px-4 sm:px-6 lg:px-8 py-10 sm:py-12`}>
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-6 rounded-2xl border border-[#E5E5E5] bg-white p-6 sm:p-8">
          <div className="max-w-[560px]">
            <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
              365D4U Client Concierge
            </p>
            <h2 className="mt-1.5 mb-2 text-[20px] sm:text-[22px] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
              Questions about your custom piece or order?
            </h2>
            <p className="m-0 text-[14px] leading-[1.6] text-[#595959]">
              Our live support team is available {hoursSentence} Include your order
              number or design reference for the fastest reply.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Link
              href="/contact"
              prefetch={false}
              className="inline-flex items-center gap-2 rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[14px] font-medium text-white no-underline hover:bg-[#262626] transition-colors"
            >
              <MessageCircle aria-hidden="true" className="h-4 w-4" />
              <span>Contact Support</span>
            </Link>
            {email ? (
              <TrackedContactLink
                placement="editorial_help"
                channel="email"
                href={email.href}
                className="inline-flex items-center gap-2 rounded-full border border-[#D4D4D4] bg-white px-5 py-2.5 text-[14px] font-medium text-[#111111] no-underline hover:border-[#0B0B0B] transition-colors"
              >
                <Mail aria-hidden="true" className="h-4 w-4" />
                <span>{email.address}</span>
              </TrackedContactLink>
            ) : null}
            <Link
              href="/account/custom-orders"
              prefetch={false}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E5E5] bg-[#F8F9FA] px-4 py-2.5 text-[13px] font-medium text-[#333333] no-underline hover:border-[#0B0B0B] hover:text-[#0B0B0B] transition-colors"
            >
              <span>My Custom Orders</span>
              <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      </div>
    </section>
  )
}

/**
 * Dynamic support hours phrase for `OurServiceSection` Card 3 (keeps 1.5 years free warranty locked).
 */
export function OurServiceSupportPhrase() {
  const { support } = useContactChannels()
  return (
    <>
      {isDefault247Hours(support.hours_detail)
        ? '24/7 online support'
        : support.concierge_title}
    </>
  )
}
