import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import type { StudioMedia } from '@d4u/contracts/studio-order'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const WEB_SRC = path.resolve(THIS_DIR, '../src')

function loadStudioOrderMedia() {
  const require = createRequire(import.meta.url)
  const source = readFileSync(path.join(WEB_SRC, 'components/account/StudioOrderMedia.tsx'), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  })
  const exports: Record<string, unknown> = {}
  new Function('require', 'exports', outputText)((id: string) => require(id), exports)
  return exports as {
    StudioStageGallery: React.FC<{
      media: readonly StudioMedia[]
      label: string
      videoLabel?: string
      stageClassName?: string
    }>
    StudioMediaPreview: React.FC<{
      item: StudioMedia
      label: string
      triggerClassName?: string
      videoLabel?: string
    }>
  }
}

test('Item 725: StudioStageGallery renders full-resolution hero stage, Original link, and omits redundant thumbnail strip for single image', () => {
  const { StudioStageGallery } = loadStudioOrderMedia()
  const singleMedia: StudioMedia[] = [
    {
      type: 'image',
      url: 'https://img.3654u.top/c365/order-media/sketch/23/full-res-front.webp',
    },
  ]

  const html = renderToStaticMarkup(
    React.createElement(StudioStageGallery, {
      media: singleMedia,
      label: 'Sketch',
    })
  )

  assert.match(html, /data-testid="studio-stage-gallery"/)
  assert.match(html, /data-testid="studio-stage-hero-trigger"/)
  assert.match(html, /aria-label="Open Sketch · 1"/)
  assert.match(html, /src="https:\/\/img\.3654u\.top\/c365\/order-media\/sketch\/23\/full-res-front\.webp"/)
  assert.match(html, /data-testid="studio-stage-zoom-btn"/)
  assert.match(html, /data-testid="studio-stage-original-link"/)
  assert.match(html, /target="_blank"/)
  assert.match(html, /rel="noopener noreferrer"/)
  assert.match(html, /object-contain/)
  assert.doesNotMatch(html, /object-cover/)
  // Single image omits thumbnail strip and prev/next buttons
  assert.doesNotMatch(html, /data-testid="studio-stage-thumbs"/)
  assert.doesNotMatch(html, /data-testid="studio-stage-prev"/)
  assert.doesNotMatch(html, /data-testid="studio-stage-next"/)
})

test('Item 725: StudioStageGallery renders multi-image switcher, counter, and supports 15 finished photos without page overflow', () => {
  const { StudioStageGallery } = loadStudioOrderMedia()
  const fifteenPhotos: StudioMedia[] = Array.from({ length: 15 }, (_, idx) => ({
    type: 'image' as const,
    url: `https://img.3654u.top/c365/order-media/finished/photo-${idx + 1}.webp`,
  }))

  const html = renderToStaticMarkup(
    React.createElement(StudioStageGallery, {
      media: fifteenPhotos,
      label: 'Finished Piece',
    })
  )

  assert.match(html, /data-testid="studio-stage-counter"[^>]*>1 \/ 15</)
  assert.match(html, /data-testid="studio-stage-prev"/)
  assert.match(html, /data-testid="studio-stage-next"/)
  assert.match(html, /data-testid="studio-stage-thumbs"/)
  assert.match(html, /max-w-\[480px\]/)
  assert.match(html, /aspect-\[4\/5\]/)
  assert.match(html, /overflow-x-auto/)
  assert.match(html, /\[scrollbar-width:none\]/)
  assert.match(html, /\[&amp;::-webkit-scrollbar\]:hidden/)
  assert.match(html, /data-testid="studio-stage-thumb-0"/)
  assert.match(html, /data-testid="studio-stage-thumb-14"/)
  assert.match(html, /src="https:\/\/img\.3654u\.top\/c365\/order-media\/finished\/photo-1\.webp"/)
  assert.match(html, /src="https:\/\/img\.3654u\.top\/c365\/order-media\/finished\/photo-15\.webp"/)
  // Thumbnails load eagerly so mobile/desktop strip never shows blank placeholder tiles
  assert.doesNotMatch(html, /data-testid="studio-stage-thumb-2"[\s\S]*?loading="lazy"/)
})

test('Item 725: StudioStageGallery renders clean video stage without image-only Zoom/Original buttons', () => {
  const { StudioStageGallery } = loadStudioOrderMedia()
  const videoOnly: StudioMedia[] = [
    {
      type: 'video',
      url: 'https://img.3654u.top/c365/order-media/casting/clip.mp4',
    },
  ]

  const html = renderToStaticMarkup(
    React.createElement(StudioStageGallery, {
      media: videoOnly,
      label: 'Silver Mold & Casting',
      videoLabel: 'Play video',
    })
  )

  assert.match(html, /aria-label="Open Silver Mold &amp; Casting · 1"/)
  assert.match(html, /Play video/)
  assert.doesNotMatch(html, /data-testid="studio-stage-zoom-btn"/)
  assert.doesNotMatch(html, /data-testid="studio-stage-original-link"/)
  assert.doesNotMatch(html, /data-testid="studio-stage-thumbs"/)
})

test('Item 725: gallery & lightbox sources obey solid-surface redline (0 backdrop-blur, 0 object-cover on studio media, full zoom + Original controls)', () => {
  const mediaSrc = readFileSync(path.join(WEB_SRC, 'components/account/StudioOrderMedia.tsx'), 'utf8')
  const trackSrc = readFileSync(path.join(WEB_SRC, 'components/track/OrderTrackView.tsx'), 'utf8')
  const detailSrc = readFileSync(path.join(WEB_SRC, 'components/account/UnifiedOrderDetailView.tsx'), 'utf8')

  const forbiddenBackdropRe = new RegExp('backdrop' + '-(?:blur|filter)', 'i')
  for (const [name, src] of [
    ['StudioOrderMedia.tsx', mediaSrc],
    ['OrderTrackView.tsx', trackSrc],
    ['UnifiedOrderDetailView.tsx', detailSrc],
  ] as const) {
    assert.equal(forbiddenBackdropRe.test(src), false, `${name} must not use backdrop-blur/filter`)
  }

  assert.equal(mediaSrc.includes('object-cover'), false, 'StudioOrderMedia must never use object-cover')
  assert.equal(mediaSrc.includes('object-contain'), true)
  assert.equal(mediaSrc.includes('studio-lightbox-zoom-toggle'), true)
  assert.equal(mediaSrc.includes('studio-lightbox-zoom-in'), true)
  assert.equal(mediaSrc.includes('studio-lightbox-zoom-out'), true)
  assert.equal(mediaSrc.includes('studio-lightbox-original-link'), true)
  assert.equal(mediaSrc.includes('studio-lightbox-prev'), true)
  assert.equal(mediaSrc.includes('studio-lightbox-next'), true)
  assert.equal(trackSrc.includes('<StudioStageGallery'), true)
  assert.equal(detailSrc.includes('<StudioStageGallery'), true)
  // Item 731: Sketch stage & gallery labels are unified to 'Sketch' (zero '2D Design' drift)
  assert.equal(mediaSrc.includes("sketch: 'Sketch'"), true)
  assert.equal(mediaSrc.includes('2D Design'), false)
})
