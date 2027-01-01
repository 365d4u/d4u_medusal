'use client'

import type { ComponentPropsWithRef } from 'react'
import {
  contactChannelForHref,
  recordContactLinkBehavior,
  trackContact,
  type BehaviorContactHint,
  type ContactInput,
} from '@/lib/tracking'

interface Props extends ComponentPropsWithRef<'a'>, Omit<ContactInput, 'channel'> {
  href: string
  channel?: ContactInput['channel']
  targetType?: BehaviorContactHint
}

export function TrackedContactLink({
  channel, targetType, placement, productId, productHandle, pageType, onClick, href, ...rest
}: Props) {
  const inferredChannel =
    channel ??
    (typeof contactChannelForHref === 'function' ? contactChannelForHref(href) : undefined) ??
    (placement === 'livestream_widget' ? 'live_chat' : undefined)
  const inferredTrackId =
    inferredChannel === 'whatsapp'
      ? 'whatsapp_cta'
      : inferredChannel === 'sms' || inferredChannel === 'imessage'
        ? 'sms_cta'
        : inferredChannel === 'email'
          ? 'web_email_cta'
          : inferredChannel === 'live_chat'
            ? 'live_chat_cta'
            : undefined

  return (
    <a
      data-contact-placement={placement}
      data-track-id={inferredTrackId}
      data-contact-target-type={targetType}
      href={href}
      {...rest}
      onClick={(event) => {
        const resolved =
          channel ??
          (typeof contactChannelForHref === 'function' ? contactChannelForHref(href) : undefined) ??
          (placement === 'livestream_widget' ? 'live_chat' : undefined)
        if (resolved) {
          const social = ['instagram', 'facebook', 'youtube', 'tiktok'].includes(resolved)
          trackContact?.({ channel: social ? 'social' : resolved, placement, pageType, productId, productHandle })
        }
        recordContactLinkBehavior?.({
          href,
          targetHint: targetType,
          placement,
          domEvent: event,
        })
        onClick?.(event)
      }}
    />
  )
}
