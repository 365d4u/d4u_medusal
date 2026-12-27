/**
 * Lightweight Cloudflare Worker edge router for /lp and /lp/*.
 *
 * Deployment model (for future Cloudflare orange-cloud DNS cutover):
 * - Proxies ONLY `/lp` and `/lp/*` to the dedicated Cloudflare Pages deployment.
 * - Passes every other path (`/checkout`, `/pay/*`, `/payit/*`, `/account/*`, `/api/*`, etc.)
 *   straight through to the main origin untouched.
 */

export interface Env {
  /** Target Cloudflare Pages origin serving Astro LP, e.g. https://d4u-lp.pages.dev */
  LP_PAGES_ORIGIN: string
  /** Optional explicit origin fallback (defaults to pass-through fetch(request)) */
  MAIN_ORIGIN?: string
}

const LP_ROUTE_PATTERN = /^\/lp(?:\/|$)/

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const incomingUrl = new URL(request.url)

    if (!LP_ROUTE_PATTERN.test(incomingUrl.pathname)) {
      if (env.MAIN_ORIGIN) {
        const originUrl = new URL(incomingUrl.pathname + incomingUrl.search, env.MAIN_ORIGIN)
        return fetch(new Request(originUrl.toString(), request))
      }
      return fetch(request)
    }

    const pagesOrigin = (env.LP_PAGES_ORIGIN || '').replace(/\/+$/, '')
    if (!pagesOrigin) {
      return new Response('LP_PAGES_ORIGIN is not configured', { status: 503 })
    }

    const upstreamUrl = new URL(incomingUrl.pathname + incomingUrl.search, pagesOrigin)
    const upstreamHeaders = new Headers(request.headers)
    upstreamHeaders.set('Host', upstreamUrl.host)
    upstreamHeaders.set('X-Forwarded-Host', incomingUrl.host)
    upstreamHeaders.set('X-Forwarded-Proto', incomingUrl.protocol.replace(/:$/, ''))

    const upstreamRequest = new Request(upstreamUrl.toString(), {
      method: request.method,
      headers: upstreamHeaders,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
      redirect: 'manual',
    })

    const upstreamResponse = await fetch(upstreamRequest)
    const responseHeaders = new Headers(upstreamResponse.headers)
    responseHeaders.set('X-D4U-Edge-Router', 'lp-pages')

    return new Response(upstreamResponse.body, {
      status: upstreamResponse.status,
      statusText: upstreamResponse.statusText,
      headers: responseHeaders,
    })
  },
}
