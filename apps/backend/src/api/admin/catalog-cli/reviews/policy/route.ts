import { contentRoute } from '../../../../../lib/catalog-cli/http'

export const AUTHENTICATE = false
export const GET = contentRoute('reviews', 'policy')
export const POST = contentRoute('reviews', 'save-policy')
