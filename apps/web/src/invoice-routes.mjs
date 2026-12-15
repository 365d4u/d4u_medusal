import { readFile, writeFile } from 'node:fs/promises'
import { buildCustomRoute } from 'next/dist/lib/build-custom-route.js'

// Next 15 inserts the slash redirect before middleware and all user redirects.
// Keep its original path capture, destination and query handling. Old keys must
// never be echoed by a 308. Gateway POSTs need a private 303 on their first hop.
export default {
  name: 'legacy-invoice-links',
  async onBuildComplete() {
    const file = new URL('../.next/routes-manifest.json', import.meta.url)
    const manifest = JSON.parse(await readFile(file, 'utf8'))
    const slash = manifest.redirects.find(
      route => route.internal && route.source === '/:path+/' &&
        route.destination === '/:path+' && route.statusCode === 308
    )
    if (!slash) throw new Error('Check the Next.js trailing slash redirect before releasing invoice links.')
    const guard = '((?!/payit/[^/]+/[^/]+/$|/checkout/order-pay/[^/]+/$|/pay/inv_[a-z0-9]{1,11}[.][a-z0-9_-]{24}/$))'
    Object.assign(slash, buildCustomRoute('redirect', { ...slash, source: guard + slash.source }))

    // Next's custom redirects already accept an optional trailing slash. Run
    // the shipping aliases before slash removal so both forms take one hop.
    const shipping = manifest.redirects.filter(route => route.destination === '/shipping-policy')
    manifest.redirects = [...shipping, ...manifest.redirects.filter(route => !shipping.includes(route))]
    await writeFile(file, JSON.stringify(manifest, null, 2))
  },
}
