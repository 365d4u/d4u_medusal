import { installmentMethod } from '@/lib/installments'
import {
  formatInvoiceLineTotal,
  formatInvoiceMajorMoney,
  type InvoiceAddress,
  type PublicInvoiceView,
} from '@/lib/invoice-api'
import styles from './InvoiceReceipt.module.css'

const paidDate = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Shanghai',
})
const paidClock = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Shanghai',
})
function receiptTime(value: number) {
  return <time dateTime={new Date(value).toISOString()}>{paidDate.format(value)} {paidClock.format(value)} (UTC+8)</time>
}
const countries = new Intl.DisplayNames(['en-US'], { type: 'region' })
const paymentLabels = new Map([
  ['pp_paypal_paypal', 'PayPal'],
  ['pp_oceanpayment_oceanpayment', 'Debit or Credit Card Payment'],
  ['pp_oceanpayment-applepay_oceanpayment', 'ApplePay Payment'],
])

function BillingAddress({ address }: { address?: InvoiceAddress | null }) {
  if (!address?.address_1) return null
  const country = address.country_code?.toUpperCase() ?? ''
  const lines = [
    [address.first_name, address.last_name].filter(Boolean).join(' '),
    address.company,
    address.address_1,
    address.address_2,
    [address.city, address.province, address.postal_code].filter(Boolean).join(', '),
    /^[A-Z]{2}$/.test(country) ? countries.of(country) : country,
    address.phone,
  ].filter(Boolean)

  return (
    <section aria-labelledby="invoice-billing-address-title" className={styles.address}>
      <h2 id="invoice-billing-address-title">Billing address</h2>
      <address>{lines.map((line, index) => <div key={index}>{line}</div>)}</address>
    </section>
  )
}

export function InvoiceReceipt({ invoice }: { invoice: PublicInvoiceView }) {
  const payment = invoice.receipt_payment
  const paidAt = Date.parse(payment?.paid_at ?? '')
  const heldAt = Date.parse(payment?.held_at ?? '')
  const method = payment && (paymentLabels.get(payment.provider_id) ?? installmentMethod(payment.provider_id))
  const total = formatInvoiceMajorMoney(invoice.amount, invoice.currency_code)

  return (
    <div className={styles.receipt} data-testid="invoice-paid-receipt">
      <h1>Order received</h1>
      <section aria-label="Order summary">
        <p className={styles.thanks}>Thank you. Your order has been received.</p>
        <dl className={styles.summary}>
          <div className={styles.highlight}><dt>Order #:</dt><dd>{invoice.display_id}</dd></div>
          {Number.isFinite(heldAt) && heldAt < paidAt && (
            <div><dt>On Hold:</dt><dd>{receiptTime(heldAt)}</dd></div>
          )}
          {Number.isFinite(paidAt) && (payment?.time_basis === 'receipt_received_at'
            ? <div><dt>Payment successful:</dt><dd>{receiptTime(paidAt)}</dd></div>
            : <div><dt>Paid Date:</dt><dd><time dateTime={new Date(paidAt).toISOString()}>{paidDate.format(paidAt)}</time></dd></div>
          )}
          <div><dt>Total:</dt><dd data-testid="invoice-receipt-total">{total}</dd></div>
          {invoice.email && (
            <div className={styles.highlight}><dt>Email:</dt><dd>{invoice.email}</dd></div>
          )}
          {method && <div><dt>Payment:</dt><dd>{method}</dd></div>}
        </dl>
      </section>
      <section aria-labelledby="invoice-receipt-details">
        <h2 id="invoice-receipt-details">Order details</h2>
        <table className={styles.items} aria-labelledby="invoice-receipt-details">
          <thead><tr><th scope="col">Product</th><th scope="col">Total</th></tr></thead>
          <tbody>
            {invoice.items.map((item, index) => (
              <tr key={index}>
                <td>
                  {item.title}
                  {item.quantity > 1 && <span className={styles.quantity}> × {item.quantity}</span>}
                  {index === 0 && invoice.customer_note && <div className={styles.note}>{invoice.customer_note}</div>}
                </td>
                <td>{formatInvoiceLineTotal(item.unit_price, item.quantity, invoice.currency_code)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><th scope="row">Total:</th><td>{total}</td></tr></tfoot>
        </table>
      </section>
      <BillingAddress address={invoice.billing_address} />
    </div>
  )
}

export function InvoiceAlreadyPaid({ number, receiptPath }: { number: number; receiptPath: string }) {
  return (
    <div className={styles.paidLink}>
      <section className={styles.paidNotice} data-testid="invoice-already-paid" aria-labelledby="invoice-already-paid-title">
        <span className={styles.paidIcon} aria-hidden="true">!</span>
        <div>
          <h1 id="invoice-already-paid-title">Order #{number}</h1>
          <p><span className={styles.paidCheck} aria-hidden="true">✓</span> Your payment was successful, and the order status is now <strong>Paid</strong>.</p>
          <p>This link can no longer be used to make another payment.</p>
          <p>If you need any assistance, please feel free to <a href="/contact">contact us</a>.</p>
        </div>
      </section>
      <a className={styles.receiptLink} href={receiptPath}>View receipt</a>
    </div>
  )
}
