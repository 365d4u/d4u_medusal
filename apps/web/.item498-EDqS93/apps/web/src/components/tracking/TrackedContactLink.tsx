'use client'

import type { ComponentPropsWithRef } from 'react'
import { contactChannelForHref, trackContact, type ContactInput } from '@/lib/tracking'

interface Props extends ComponentPropsWithRef<'a'>, Omit<ContactInput, 'channel'> {
  href: string
  channel?: ContactInput['channel']
}

export function TrackedContactLink({
  channel, placement, productId, productHandle, pageType, onClick, href, ...rest
}: Props) {
  return (
    <a
      data-contact-placement={placement}
      href={href}
      {...rest}
      onClick={(event) => {
        const resolved = channel ?? contactChannelForHref(href) ?? (placement === 'livestream_widget' ? 'live_chat' : undefined)
        if (resolved) {
          const social = ['instagram', 'facebook', 'youtube', 'tiktok'].includes(resolved)
          trackContact({ channel: social ? 'social' : resolved, placement, pageType, productId, productHandle })
        }
        onClick?.(event)
      }}
    />
  )
}
