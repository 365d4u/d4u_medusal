import { issuePreviewCode } from '../../../../lib/storefront-preview'

// Only the verified IAM session is accepted, never Medusa API keys.
export const AUTHENTICATE = false
export const POST = issuePreviewCode
