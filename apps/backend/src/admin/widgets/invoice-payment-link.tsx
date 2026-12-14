import { defineWidgetConfig } from '@medusajs/admin-sdk'
import { useEffect, useRef, useState } from 'react'
import { useAdminI18n } from '../lib/admin-i18n'

const InvoicePaymentLink = ({ data }: any) => {
  const { t } = useAdminI18n()
  const [invoice, setInvoice] = useState<any>()
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  useEffect(() => {
    if (data?.metadata?.is_invoice) {
      fetch('/admin/invoices?search=' + encodeURIComponent(data.id), { credentials: 'include' })
        .then(r => r.json())
        .then(d => setInvoice(d.invoices?.[0]))
        .catch(() => {})
    }
  }, [data?.id])

  if (!data?.metadata?.is_invoice) return null

  const handleCopy = async () => {
    if (!invoice?.payment_url) return
    try {
      await navigator.clipboard?.writeText(invoice.payment_url)
      setCopied(true)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setCopied(false), 1600)
    } catch {
      // Ignore clipboard failures in restricted contexts.
    }
  }

  return (
    <div style={{ background: 'white', padding: 24, borderRadius: 12, border: '1px solid #e5e7eb' }}>
      <h2>{t('d4u.widgets.invoicePaymentLink.title')}</h2>
      {invoice ? (
        <>
          <p>
            #{invoice.display_id} ·{' '}
            {invoice.status === 'paid'
              ? t('d4u.widgets.invoicePaymentLink.paid')
              : t('d4u.widgets.invoicePaymentLink.unpaid')}
          </p>
          <a href={invoice.payment_url} target="_blank" rel="noreferrer">
            {t('d4u.widgets.invoicePaymentLink.viewLink')}
          </a>
          <button type="button" style={{ marginLeft: 18 }} onClick={() => void handleCopy()}>
            {copied ? t('d4u.widgets.invoicePaymentLink.copied') : t('d4u.widgets.invoicePaymentLink.copyLink')}
          </button>
        </>
      ) : (
        <p>{t('d4u.widgets.invoicePaymentLink.loading')}</p>
      )}
    </div>
  )
}

export const config = defineWidgetConfig({ zone: 'order.details.side.after' })
export default InvoicePaymentLink
