import { pdsOrderMedia } from '../../../../../lib/pds-order-media-http'

// The PDS middleware requires a verified IAM actor for both CLI and console.
export const AUTHENTICATE = false
export const POST = pdsOrderMedia('presign')
