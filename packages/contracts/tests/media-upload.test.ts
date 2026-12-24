import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ADMIN_IMAGE_MAX_EDGE_PX, DIRECT_UPLOAD_CACHE_CONTROL, IMAGE_JPEG_FALLBACK_QUALITY,
  IMAGE_MAX_BYTES, IMAGE_UPLOAD_ALLOWED_MIME_TYPES, IMAGE_WEBP_QUALITY, STOREFRONT_IMAGE_MAX_EDGE_PX,
  imageUploadFilenameSlug, validateDirectImageUploadComplete, validateDirectImageUploadPrepare,
} from '../src'

const input = { filename: 'Gold Ring.JPG', content_type: 'image/webp', content_length: 1 }

test('image output and publishing settings are shared across clients', () => {
  assert.deepEqual(IMAGE_UPLOAD_ALLOWED_MIME_TYPES, ['image/webp', 'image/jpeg', 'image/png', 'image/gif'])
  assert.deepEqual([ADMIN_IMAGE_MAX_EDGE_PX, STOREFRONT_IMAGE_MAX_EDGE_PX], [2048, 1600])
  assert.deepEqual([IMAGE_WEBP_QUALITY, IMAGE_JPEG_FALLBACK_QUALITY], [0.82, 0.85])
  assert.equal(IMAGE_MAX_BYTES, 10485760)
  assert.equal(DIRECT_UPLOAD_CACHE_CONTROL, 'public, max-age=31536000, immutable')
})

test('prepare accepts only exact image MIME types and integer output sizes within bounds', () => {
  for (const content_type of IMAGE_UPLOAD_ALLOWED_MIME_TYPES) {
    for (const content_length of [1, IMAGE_MAX_BYTES]) {
      const value = { ...input, content_type, content_length }
      assert.deepEqual(validateDirectImageUploadPrepare(value), value)
    }
  }
  for (const content_type of ['image/svg+xml', 'image/jpg', 'Image/PNG', 'image/png ', 'image/png;x', 'video/mp4', null])
    assert.equal(validateDirectImageUploadPrepare({ ...input, content_type }), null)
  for (const content_length of [0, -1, 1.1, NaN, Infinity, '10', null, IMAGE_MAX_BYTES + 1])
    assert.equal(validateDirectImageUploadPrepare({ ...input, content_length }), null)
  for (const value of [null, [], {}, { ...input, key: 'overwrite.jpg' }])
    assert.equal(validateDirectImageUploadPrepare(value), null)
})

test('image keys use bounded safe stems and never accept paths or control characters', () => {
  assert.equal(imageUploadFilenameSlug(input.filename), 'gold-ring')
  assert.equal(imageUploadFilenameSlug('A #.php.jpeg'), 'a-php')
  assert.equal(imageUploadFilenameSlug('首饰.webp'), 'image')
  assert.equal(imageUploadFilenameSlug('a'.repeat(200)), 'a'.repeat(80))
  for (const filename of ['', '  ', '..', '.jpg', '../x', 'a\\x', 'x%2fy', 'x%5Cy', '%2E%2E',
    'x\0.jpg', 'x\n.jpg', 'a\u007f.png', 'a\u202e.png', 'a'.repeat(256), 1]) {
    assert.equal(imageUploadFilenameSlug(filename), null)
    assert.equal(validateDirectImageUploadPrepare({ ...input, filename }), null)
  }
})

test('complete accepts an opaque ticket and optional paired dimensions', () => {
  const value = { upload_ticket: 'abc.' + 'x'.repeat(43) }
  assert.deepEqual(validateDirectImageUploadComplete(value), value)
  const sized = {...value,width:400,height:800}
  assert.deepEqual(validateDirectImageUploadComplete(sized),sized)
  assert.equal(validateDirectImageUploadComplete({...sized,width:8193}),null)
  assert.equal(validateDirectImageUploadComplete({...value,width:42}),null)
  for (const invalid of [null, [], {}, { upload_ticket: 1 }, { upload_ticket: 'x' }, { ...value, actor_id: 'x' }])
    assert.equal(validateDirectImageUploadComplete(invalid), null)
})
