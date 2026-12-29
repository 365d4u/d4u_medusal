import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'

const WEB_SRC = path.resolve(import.meta.dirname, '../src')

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(WEB_SRC, relPath), 'utf8')
}

describe('Item 1022: DailyShipmentsToast bottom-left placement & Official update anti-overlap', () => {
  it('anchors DailyShipmentsToast bottom-left via --official-video-offset / --official-video-bottom-offset (never above Message Us, zero backdrop-blur)', () => {
    const toastSrc = readSrc('components/storefront/DailyShipmentsToast.tsx')

    assert.match(toastSrc, /data-position-anchor="bottom-left"/)
    assert.match(toastSrc, /left-\[var\(--official-video-offset,0px\)\]/)
    assert.match(toastSrc, /bottom-\[var\(--official-video-bottom-offset,0px\)\]/)
    assert.match(toastSrc, /DAILY_SHIPMENTS_DESKTOP_MEDIA_QUERY\s*=\s*'\(min-width: 768px\)'/)
    assert.match(toastSrc, /\/timeline#/)
    assert.match(toastSrc, /data-testid="daily-shipments-toast-close"/)

    // Decoupled from legacy right-side / Message Us vertical stacking
    assert.equal(
      toastSrc.includes('ml-auto'),
      false,
      'DailyShipmentsToast must not push right with ml-auto'
    )
    assert.equal(
      toastSrc.includes('--order-offset'),
      false,
      'DailyShipmentsToast must not couple to --order-offset above Message Us'
    )
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(toastSrc),
      false,
      'DailyShipmentsToast must contain zero backdrop-blur'
    )
  })

  it('coordinates StatementVideo expanded/minimized/hidden layout into FloatingContactWidget CSS custom properties with 12px clearance', () => {
    const widgetSrc = readSrc('components/storefront/FloatingContactWidget.tsx')
    const videoSrc = readSrc('components/storefront/StatementVideo.tsx')

    assert.match(widgetSrc, /OFFICIAL_VIDEO_TOAST_GAP_PX\s*=\s*12/)
    assert.match(widgetSrc, /'--official-video-offset'/)
    assert.match(widgetSrc, /'--official-video-bottom-offset'/)
    assert.match(widgetSrc, /reportOfficialVideoLayout/)
    assert.match(widgetSrc, /data-official-video-state=\{officialVideoLayout\.state\}/)

    assert.match(videoSrc, /reportOfficialVideoLayout/)
    assert.match(videoSrc, /data-statement-video-state=\{effectiveMinimized \? 'minimized' : 'expanded'\}/)
    assert.match(videoSrc, /new ResizeObserver\(syncMetrics\)/)
    assert.equal(/backdrop-blur|backdrop-filter/i.test(videoSrc), false)
  })

  it('removes obsolete right-stack DailyToast spacer from OrderHelp.module.css and preserves payment route isolation', () => {
    const orderHelpCss = readSrc('components/storefront/OrderHelp.module.css')
    assert.equal(
      orderHelpCss.includes('calc(var(--order-offset) + 84px)'),
      false,
      'OrderHelp.module.css must not keep obsolete +84px right-stack spacer for DailyShipmentsToast'
    )
    assert.equal(
      orderHelpCss.includes('.dock:has(> .expanded) > [data-footer-hidden]'),
      false,
      'OrderHelp.module.css must not hide left-anchored DailyShipmentsToast when OrderHelp expands'
    )
    assert.match(orderHelpCss, /bottom:\s*var\(--order-offset\);/)
    assert.equal(/backdrop-blur|backdrop-filter/i.test(orderHelpCss), false)

    const chromeSrc = readSrc('components/layout/StorefrontChrome.tsx')
    assert.ok(chromeSrc.includes('/^\\/checkout\\/?$/'))
    assert.ok(chromeSrc.includes('/^\\/payit\\/'))
    assert.ok(chromeSrc.includes('/^\\/pay\\/'))
    assert.ok(chromeSrc.includes('{!checkout && !authForm && ('))
  })
})
