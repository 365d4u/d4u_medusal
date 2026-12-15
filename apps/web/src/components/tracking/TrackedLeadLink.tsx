'use client'

import type { AnchorHTMLAttributes, ReactNode } from 'react'
import { trackLead, type LeadEventType } from '@/lib/tracking'

export interface TrackedLeadAnchorProps
  extends AnchorHTMLAttributes<HTMLAnchorElement> {
  leadType: LeadEventType
  channel?: string
  productId?: string
  pageType?: string
  children: ReactNode
}

export function TrackedLeadAnchor({
  leadType,
  channel,
  productId,
  pageType,
  onClick,
  children,
  ...rest
}: TrackedLeadAnchorProps) {
  return (
    <a
      {...rest}
      onClick={(event) => {
        trackLead({
          leadType,
          channel,
          productId,
          pageType,
        })
        onClick?.(event)
      }}
    >
      {children}
    </a>
  )
}
