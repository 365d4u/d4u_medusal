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
    const guardedTrailingSlashPatterns = [
      // The production proxy redirects /cart to /cart/. Serve that URL without redirecting back.
      '/cart/$',
      '/payit/[^/]+/[^/]+/$',
      '/payit/[^/]+/[^/]+/thank-you/$',
      '/checkout/order-pay/[^/]+/$',
      '/payment/return/$',
      '/pay/irt_[a-z0-9]{1,11}[.][0-9]{10}[.][a-zA-Z0-9_-]{24}/$',
      '/pay/inv_[a-z0-9]{1,11}[.][a-zA-Z0-9_-]{24}/$',
      '/semi-custom/$',
      '/full-custom/$',
      // Flat 1-segment non-root category aliases (e.g. /product-category/ring/, /logo/, /others-pendant/, /name-pendants/, /woman/)
      '/product-category/(?!high-custom/$|ready-to-ship/$|store/$)[^/]+/$',
      // 2-segment missing-parent aliases under high-custom (e.g. /product-category/high-custom/fullsemi/, /others-pendant/, /logo/, /others/, /name-pendants/)
      '/product-category/high-custom/(?!pendant/$|chain/$|ring/$|bracelet/$|earrings/$|grillz/$|watch/$|glasses/$|group-product/$)[^/]+/$',
      // Multi-segment paths containing any retired/legacy segment anywhere in the chain
      '/product-category/semi-custom(?:/[^/]+){0,5}/$',
      '/product-category/fullsemi(?:/[^/]+){0,5}/$',
      '/product-category/full-custom(?:/[^/]+){0,5}/$',
      '/product-category/(?:[^/]+/){0,5}fullsemi(?:/[^/]+){0,5}/$',
      '/product-category/(?:[^/]+/){0,5}big-pointer(?:/[^/]+){0,5}/$',
      '/product-category/(?:[^/]+/){0,5}[^/]+-personalized(?:/[^/]+){0,5}/$',
    ].join('|')
    const guard = `((?!${guardedTrailingSlashPatterns}))`
    Object.assign(slash, buildCustomRoute('redirect', { ...slash, source: guard + slash.source }))

    // Next's custom redirects already accept an optional trailing slash. Run
    // the shipping aliases and exact retired custom-taxonomy redirects before
    // slash removal so both trailing-slash and non-trailing-slash forms take one hop.
    const hoistedBeforeSlash = manifest.redirects.filter(
      route =>
        route.destination === '/shipping-policy' ||
        route.source === '/product-category/semi-custom' ||
        route.source === '/product-category/fullsemi'
    )
    manifest.redirects = [
      ...hoistedBeforeSlash,
      ...manifest.redirects.filter(route => !hoistedBeforeSlash.includes(route)),
    ]
    await writeFile(file, JSON.stringify(manifest, null, 2))
  },
}
