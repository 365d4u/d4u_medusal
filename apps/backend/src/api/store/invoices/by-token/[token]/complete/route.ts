import { storeInvoiceEndpoint } from '../../../../../../lib/store-invoice-http'

export const AUTHENTICATE = false
export const POST = storeInvoiceEndpoint('token', 'complete')
