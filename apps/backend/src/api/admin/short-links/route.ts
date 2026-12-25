import { endpoint } from '../../../lib/customization-http'
import { createShortLink, listShortLinks } from '../../../lib/short-links'
import { staff } from '../../../modules/customization/store'

export const AUTHENTICATE = false
export const GET = endpoint('staff',(_rt,{body,actor})=>
  listShortLinks(staff(actor).can_manage_short_links ? body : {...body,namespace:'p'}))
export const POST = endpoint('staff',(_rt,{body,actor})=>createShortLink(body,staff(actor).id),201)
