import { requireWooMobileStaff } from '../../lib/woo-mobile-auth'
import { mobileXmlRpc } from '../../lib/woo-mobile-discovery'
import { wooMobileRoute } from '../../lib/woo-mobile-response'

export const GET = wooMobileRoute(async (_req, res) => {
  res.setHeader('Allow', 'POST')
  res.status(405).type('text/plain').send('XML-RPC server accepts POST requests only.')
})

export const POST = wooMobileRoute(async (req, res) => {
  const response = await mobileXmlRpc(req.body, (username, password) => {
    const authorization = 'Basic ' + Buffer.from(username + ':' + password).toString('base64')
    return requireWooMobileStaff({ headers: { authorization } }, 'read')
  })
  res.type('text/xml').send(response)
})
