'use client'

import Link from 'next/link'
import { ChevronRight } from 'lucide-react'
import { useContactChannels } from '@/components/contact/ContactChannelsProvider'
import {
  ChannelGlyph,
  getChannelDisplayLabel,
} from '@/components/storefront/ContactChannelMenuPanel'
import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import { getResolvedChannelDefinition } from '@/lib/contact-channels'

export function QuickContacts() {
  const channels = useContactChannels()
  // Use the floating menu's order, availability and visitor-specific numbers.
  const links = channels.surfaces.quick.flatMap((id) => {
    if (id !== 'sms' && id !== 'whatsapp' && id !== 'phone' && id !== 'email') return []
    const channel = getResolvedChannelDefinition(channels, id)
    return channel ? [channel] : []
  })

  if (!links.length) {
    return (
      <Link href="/contact" prefetch={false} className="inline-block py-3 font-semibold underline">
        Contact us
      </Link>
    )
  }

  const fourChannels = links.length === 4
  return (
    <div
      className={`mx-auto flex max-w-[340px] flex-col divide-y divide-[#e8e6e1] border-y border-[#e8e6e1] ${
        fourChannels ? 'md:max-w-[920px]' : 'md:max-w-[800px]'
      } md:flex-row md:divide-x md:divide-y-0 md:py-3`}
    >
      {links.map((channel) => (
        <TrackedContactLink
          key={channel.id}
          placement="custom365d_notice"
          channel={channel.id}
          href={channel.href}
          target={channel.external ? '_blank' : undefined}
          rel={channel.external ? 'noopener noreferrer' : undefined}
          data-contact-channel-id={channel.id}
          className={`group flex min-h-[60px] min-w-0 flex-1 items-center justify-center gap-3 px-1 py-2 text-left text-[#111] no-underline transition-colors hover:bg-[#f8f8f8] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-black md:min-h-[54px] md:py-1 ${
            fourChannels ? 'md:gap-2 md:max-lg:flex-col md:max-lg:text-center' : 'md:px-3'
          }`}
        >
          <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-[#111] text-white">
            <ChannelGlyph id={channel.id} />
          </span>
          <span className="min-w-0 flex-1 wrap-anywhere md:flex-initial">
            <span className="block text-[15px] font-bold leading-tight">{getChannelDisplayLabel(channel)}</span>
            <span className="mt-0.5 block text-[13px] leading-snug text-[#555] tabular-nums">{channel.displayValue}</span>
          </span>
          <ChevronRight
            className={`size-4 shrink-0 transition-transform group-hover:translate-x-0.5 ${fourChannels ? 'md:max-lg:hidden' : ''}`}
            aria-hidden="true"
          />
        </TrackedContactLink>
      ))}
    </div>
  )
}
