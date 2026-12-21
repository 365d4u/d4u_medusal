'use client'

import { useMemo, type ComponentPropsWithRef, type ReactNode } from 'react'
import { useContactChannels } from '@/components/contact/ContactChannelsProvider'
import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import {
  DEFAULT_PRIMARY_SMS_CONTACT,
  type SmsContactValue,
} from '@/lib/sms-rotation'

/**
 * Compatibility passthrough provider — SMS state now resolves directly from
 * `ContactChannelsProvider` with zero duplicate `/shop/api/sms-rotation` requests.
 */
export function SmsContactProvider({ children }: { children?: ReactNode }) {
  return <>{children}</>
}

export function useOptionalSmsContact(): SmsContactValue | null {
  const { sms } = useContactChannels()
  return useMemo<SmsContactValue | null>(
    () =>
      sms
        ? {
            id: sms.id,
            phone: sms.phone,
            display: sms.display,
            href: sms.href,
          }
        : null,
    [sms]
  )
}

export function useSmsContact(): SmsContactValue {
  const sms = useOptionalSmsContact()
  return sms ?? DEFAULT_PRIMARY_SMS_CONTACT
}

export function SmsContactDisplayValue() {
  const sms = useOptionalSmsContact()
  if (!sms) return null
  return <>{sms.display}</>
}

export interface SmsTrackedContactLinkProps
  extends Omit<ComponentPropsWithRef<'a'>, 'href'> {
  placement: string
  pageType?: string
  productId?: string
  productHandle?: string
}

/**
 * Thin client wrapper over `<TrackedContactLink>` that dynamically binds the
 * visitor's sticky rotated `sms:+1...` href from `ContactChannelsProvider`,
 * cleanly returning `null` when SMS visibility is disabled.
 */
export function SmsTrackedContactLink({
  placement,
  pageType,
  productId,
  productHandle,
  children,
  ...rest
}: SmsTrackedContactLinkProps) {
  const sms = useOptionalSmsContact()
  if (!sms) return null
  return (
    <TrackedContactLink
      href={sms.href}
      channel="sms"
      placement={placement}
      pageType={pageType}
      productId={productId}
      productHandle={productHandle}
      {...rest}
    >
      {children ?? sms.display}
    </TrackedContactLink>
  )
}
