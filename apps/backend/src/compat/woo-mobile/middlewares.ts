import type { MiddlewareRoute } from '@medusajs/framework/http'
import express from 'express'

// Parse Woo writes only after checking the feature flag. Keep shared order GETs
// available to existing Woo service consumers even when mobile is disabled.
const mobileEnabled: express.RequestHandler = (_req, res, next) => {
  if (process.env.WOO_MOBILE_ENABLED === 'true') return next()
  res.setHeader('Cache-Control', 'private, no-store')
  res.status(404).json({ code: 'rest_no_route', message: 'No route was found.', data: { status: 404 } })
}
const mobileForms = [
  mobileEnabled,
  express.urlencoded({ extended: false, limit: '8kb', inflate: false }),
  express.json({ limit: '8kb', inflate: false }),
]

export const wooMobileMiddlewares = [
  { matcher: '/xmlrpc.php', method: 'POST', bodyParser: false, middlewares: [
    mobileEnabled, express.text({ type: ['text/xml','application/xml'], limit: '8kb', inflate: false }),
  ] },
  { matcher: '/wp-login.php', method: 'POST', bodyParser: false, middlewares: mobileForms },
  { matcher: '/wp-admin', method: 'POST', bodyParser: false, middlewares: mobileForms },
  { matcher: '/wp-admin/authorize-application.php', method: 'POST', bodyParser: false, middlewares: mobileForms },
  { matcher: '/wp-json/wp/v2/users/me/application-passwords', method: 'POST', bodyParser: false, middlewares: mobileForms },
  { matcher: /^\/wp-json\/wc\/v3\/orders(?:\/[^/]+)?\/?$/i, method: ['POST','PUT'], bodyParser: false,
    middlewares: [mobileEnabled, express.json({ limit: '96kb', inflate: false })] },
] satisfies MiddlewareRoute[]
