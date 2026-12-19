import { storeInvoiceEndpoint } from '../../../../../lib/store-invoice-http'

export const AUTHENTICATE = false
export const POST = storeInvoiceEndpoint('number', 'complete')
