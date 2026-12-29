import { randomUUID } from 'node:crypto'
import { sign } from 'jsonwebtoken'
import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { Modules } from '@medusajs/framework/utils'

import { managementDb } from '../../src/lib/store-management'

jest.setTimeout(120000)
const env: Record<string, string> = { BUSINESS_ENVIRONMENT: 'test', STOREFRONT_URL: 'https://localhost' }

medusaIntegrationTestRunner({
  env,
  testSuite: ({ api, getContainer, dbConfig }) => {
    env.DATABASE_URL = dbConfig.clientUrl
    afterEach(async () => { await managementDb().end() })
    it('persists cover replacement and deletion through the native product endpoint', async () => {
      const scope = getContainer()
      const user = await scope.resolve(Modules.USER).createUsers({ email: randomUUID() + '@example.test' })
      const token = sign({ actor_id: user.id, actor_type: 'user', auth_identity_id: randomUUID() },
        scope.resolve('configModule').projectConfig.http.jwtSecret!)
      const config = { headers: { authorization: 'Bearer ' + token } }
      const service = scope.resolve(Modules.PRODUCT)
      const a = 'https://example.test/a.jpg'
      const b = 'https://example.test/b.jpg'
      const videos = { catalog_cover_video: 'https://example.test/cover.mp4', legacy: { video: 'https://example.test/detail.mp4' } }
      const product = await service.createProducts({
        title: 'Media test', thumbnail: a, images: [{ url: a }, { url: b }],
        metadata: { ...videos, legacy: { ...videos.legacy, image: a, gallery_images: [{ url: a }, { url: b }] } },
      })
      const path = '/admin/products/' + product.id + '?fields=*categories,*tags,*images,*options,*options.values,*variants,*variants.options,*variants.prices,*variants.prices.price_rules,*sales_channels,%2Bmetadata'
      // Imported videos need not pass today's validation for a new video upload.
      const rejected = await api.post(path, { thumbnail: null, images: [], metadata: product.metadata },
        { ...config, validateStatus: () => true })
      expect(rejected.status).toBe(400)
      expect(rejected.data.message).toMatch(/HTTPS MP4/)
      const remaining = product.images!.find(image => image.url === b)!
      for (const [thumbnail, images] of [[b, [{ id: remaining.id, url: b }]], [null, []]] as const) {
        const metadata = { image_width: null, image_height: null,
          legacy: { gallery_images: images.map(({ url }) => ({ type: 'image', url })) } }
        const saved = await api.post(path, { thumbnail, images, metadata }, config)
        const read = await api.get(path, config)
        const stored = await service.retrieveProduct(product.id, { relations: ['images'] })
        for (const record of [saved.data.product, read.data.product, stored]) {
          expect(record.thumbnail).toBe(thumbnail)
          expect(record.images.map(({ url }: { url: string }) => url)).toEqual(images.map(image => image.url))
          expect(record.metadata).toMatchObject(videos)
          expect(record.metadata.legacy.image).toBeFalsy()
          expect(record.metadata.legacy.gallery_images.map((image: { url: string }) => image.url))
            .toEqual(images.map(image => image.url))
        }
      }
    })
  },
})
