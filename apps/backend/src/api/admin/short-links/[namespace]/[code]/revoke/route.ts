import { endpoint } from '../../../../../../lib/customization-http'
import { revokeShortLink } from '../../../../../../lib/short-links'

export const AUTHENTICATE = false
export const POST:ReturnType<typeof endpoint> = (req,res)=>
  endpoint('staff',rt=>revokeShortLink(rt.reader,req.params.namespace,req.params.code))(req,res)
