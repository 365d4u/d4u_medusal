import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildProductAttributesSavePayload,
  normalizeProductAttributes,
  resolveSavedProductAttributesFromResponse,
  videoSlotPatch,
} from '@/lib/phase2-domains'
import { buildProductImageUpdate, buildNativeMediaPayload, productImagesWithSizes, removeProductImage, phase4CatalogApi } from '@/lib/phase4-catalog-api'

test('native creation and image replacement keep dimensions with their URL and retain unrelated metadata', () => {
  const poster = { url: 'poster', width: 640, height: 960 }
  const cover = { url: 'cover', width: 540, height: 960 }
  const detail = { url: 'detail', width: 1080, height: 1920 }
  const created = buildNativeMediaPayload({}, poster.url, [poster], { cover, detail })
  assert.deepEqual(created.images, [{ url: 'poster' }])
  assert.deepEqual(created.metadata, {
    image_width: 640, image_height: 960,
    catalog_cover_video: 'cover', catalog_cover_video_width: 540, catalog_cover_video_height: 960,
    legacy: { video: 'detail', video_width: 1080, video_height: 1920,
      gallery_images: [{ ...poster, type: 'image' }] },
  })
  const clip = { type: 'video', url: 'clip', width: 10, height: 20 }
  const product = {
    thumbnail: 'poster',
    images: [{ id: 'img1', url: 'poster' }, { id: 'img2', url: 'side' }],
    metadata: { ...created.metadata, custom: 123, legacy: {
      ...created.metadata.legacy as object, note: 'keep', seckill: { total: 10 }, sale_price_list_id: 'old',
      gallery_images: [clip, { ...poster, alt: 'first' }, { url: 'side', width: '500', height: '300' }],
    } },
  }
  const images = productImagesWithSizes(product).reverse()
  const saved = buildNativeMediaPayload(product, 'side', images)
  assert.deepEqual(saved.images, product.images.slice().reverse())
  assert.deepEqual([saved.metadata.image_width, saved.metadata.image_height], [500, 300])
  assert.equal(saved.metadata.custom, 123)
  assert.deepEqual(saved.metadata.legacy, {
    note: 'keep', video: 'detail', video_width: 1080, video_height: 1920,
    gallery_images: [clip, { url: 'side', width: 500, height: 300, type: 'image' },
      { ...poster, alt: 'first', type: 'image' }],
  })
  const replaced = buildNativeMediaPayload(product, 'new', [{ url: 'new' }], {
    cover: { url: 'new-cover' }, detail: { url: '' },
  })
  assert.deepEqual([replaced.metadata.image_width, replaced.metadata.image_height,
    replaced.metadata.catalog_cover_video_width, replaced.metadata.catalog_cover_video_height],
    [null, null, null, null])
  assert.deepEqual(replaced.metadata.legacy, { note: 'keep', video: '', video_width: null, video_height: null,
    gallery_images: [clip, { type: 'image', url: 'new', width: null, height: null }] })
})

test('video changes retain locks, reject stale pairs and reconcile server values by slot', () => {
  const baseline = { video: 'old', catalog_cover_video: 'old-cover' }
  const attrs = normalizeProductAttributes({ ...baseline, video_width: 300, video_height: 600,
    cover_video_width: 100, cover_video_height: 200 })
  const unchanged = buildProductAttributesSavePayload(attrs, baseline)
  assert.equal('video_width' in unchanged || 'cover_video_height' in unchanged, false)
  const next = { ...attrs, ...videoSlotPatch('catalog_cover_video', 'new', { width: 960, height: 540 }), video: '' }
  const changed = buildProductAttributesSavePayload(next, baseline)
  assert.deepEqual(changed, { ...unchanged, catalog_cover_video: 'new', expected_catalog_cover_video: 'old-cover',
    cover_video_width: 960, cover_video_height: 540, video: '', expected_video: 'old',
    video_width: null, video_height: null })
  const manual = buildProductAttributesSavePayload({ ...attrs, catalog_cover_video: 'manual' }, baseline)
  assert.deepEqual([manual.cover_video_width, manual.cover_video_height], [null, null])
  const resolved = resolveSavedProductAttributesFromResponse(next, baseline, {
    metadata: { catalog_cover_video: 'different', legacy: { video: 'fresh', video_width: 80, video_height: 90 } },
  })
  assert.deepEqual([resolved.attrs.cover_video_width, resolved.attrs.cover_video_height,
    resolved.attrs.video_width, resolved.attrs.video_height], [null, null, 80, 90])
})

test('removing the cover promotes the next image and serializes the final removal as null and []', async t => {
  const a = { id: 'img_a', url: 'a' }
  const b = { id: 'img_b', url: 'b' }
  const product = {
    id: 'prod_test', thumbnail: a.url, images: [a, b],
    metadata: { catalog_cover_video: 'cover', legacy: { video: 'detail', gallery_images: [a, b] } },
  }
  const next = removeProductImage(product.images, a.url, 0)
  assert.deepEqual(next, { thumbnail: b.url, images: [b] })
  assert.equal(removeProductImage(product.images, a.url, 1).thumbnail, a.url)
  const first = buildProductImageUpdate(product, next.thumbnail, next.images)
  assert.equal('catalog_cover_video' in first.metadata, false)
  assert.equal('video' in first.metadata.legacy, false)
  assert.deepEqual(first.images, [b])
  assert.equal(first.thumbnail, b.url)
  const empty = removeProductImage(next.images, next.thumbnail, 0)
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body))
    assert.equal(body.thumbnail, null)
    assert.deepEqual(body.images, [])
    assert.deepEqual(body.metadata.legacy, { gallery_images: [] })
    assert.equal('catalog_cover_video' in body.metadata, false)
    return Response.json({ product: { ...product, ...body } })
  })
  const saved = await phase4CatalogApi.updateProduct(product.id,
    buildProductImageUpdate({ ...product, ...next }, empty.thumbnail, empty.images))
  assert.equal(saved.thumbnail, null)
  assert.deepEqual(productImagesWithSizes(saved), [])
})
