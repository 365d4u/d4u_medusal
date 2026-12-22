import type { Row } from '../modules/customization/store'
import type { OrderPaidAddressV1 } from '../shared/contracts/events'
import { customizedMail } from './email-management'
import { paidEmail, type PaymentEmailDetails, type PaymentEmailStatus } from './payment-notification-outbox'
import { orderSource } from './woocommerce-contract'

function address(a?: Row | null): OrderPaidAddressV1 {
  return {
    firstName:a?.first_name || '', lastName:a?.last_name || '', company:a?.company || '',
    address1:a?.address_1 || '', address2:a?.address_2 || '', city:a?.city || '',
    country:String(a?.country_code || '').toUpperCase(), state:a?.province || '',
    postCode:a?.postal_code || '', phone:a?.phone || '',
  }
}

export function paymentEmailDetails(order: Row, method: string): PaymentEmailDetails {
  return {
    order_no:String(order.display_id), email:order.email || '', amount:Number(order.total), method,
    shipping:address(order.shipping_address), billing:address(order.billing_address),
    source_type:orderSource(order.metadata ?? {}, 'unknown'),
  }
}

export function paymentSuccessEmail(details: PaymentEmailDetails, currency: string, status: PaymentEmailStatus) {
  return customizedMail('paid_notification', {
    ORDER_ID:details.order_no, EMAIL:details.email, AMOUNT:currency.toUpperCase() + ' ' + details.amount.toFixed(2),
  }, paidEmail(details, currency, process.env.STOREFRONT_URL!, status))
}
