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
      href={href}
      {...rest}
      onClick={(event) => {
        const resolved = channel ?? contactChannelForHref(href) ?? (placement === 'livestream_widget' ? 'live_chat' : undefined)
        if (resolved) trackContact({ channel: resolved, placement, pageType, productId, productHandle })
        onClick?.(event)
      }}
    />
  )
}
