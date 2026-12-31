import { createElement } from 'react'
import { translateCustomerIdentityStatus, type AdminCustomerIdentity } from '@/lib/customer-profiles-api'
import type { AdminLocale } from '@/lib/i18n'

export function identityStatusLabel(
  identity: AdminCustomerIdentity,
  locale: AdminLocale,
  onSelectCustomerNo: (no: string) => void
) {
  const peers = identity.conflict_peer_customer_nos
  if (identity.status !== 'conflict' || !peers?.length) {
    return translateCustomerIdentityStatus(identity.status, locale)
  }
  const links = peers.map(no =>
    createElement('button', {
      key: no,
      type: 'button',
      className: 'font-mono underline underline-offset-2 hover:text-foreground cursor-pointer',
      onClick: () => onSelectCustomerNo(no),
    }, no)
  )
  return locale === 'en' ? ['Conflict with ', ...links] : ['与 ', ...links, ' 冲突']
}
