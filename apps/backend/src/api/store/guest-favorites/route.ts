import { guestFavoriteEndpoint } from '../../../lib/guest-favorites-http'

export const AUTHENTICATE = false
export const GET = guestFavoriteEndpoint('list')
export const POST = guestFavoriteEndpoint('update')
