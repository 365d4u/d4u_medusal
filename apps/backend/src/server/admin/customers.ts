import type { FastifyInstance } from 'fastify'
import { customerProfiles } from '../../lib/customer-profiles'
import { customerSearch } from '../../lib/customer-search'
import { issuePreviewCode } from '../../lib/storefront-preview'
import { runExpressHandler } from '../core/express-bridge'

const listProfilesHandler = customerProfiles('list')
const createProfileHandler = customerProfiles('create')
const detailProfileHandler = customerProfiles('detail')
const editProfileHandler = customerProfiles('edit')
const addIdentityHandler = customerProfiles('add')
const revokeIdentityHandler = customerProfiles('revoke')
const mergeProfilesHandler = customerProfiles('merge')
const previewMergeHandler = customerProfiles('preview')

export async function registerAdminCustomerRoutes(app: FastifyInstance): Promise<void> {
  // /admin/customer-profiles/* (6 path entries / 8 endpoints)
  app.get('/admin/customer-profiles', async (request, reply) => {
    await runExpressHandler(listProfilesHandler, request, reply)
  })

  app.post('/admin/customer-profiles', async (request, reply) => {
    await runExpressHandler(createProfileHandler, request, reply)
  })

  app.post('/admin/customer-profiles/merge', async (request, reply) => {
    await runExpressHandler(mergeProfilesHandler, request, reply)
  })

  app.post('/admin/customer-profiles/merge/preview', async (request, reply) => {
    await runExpressHandler(previewMergeHandler, request, reply)
  })

  app.get('/admin/customer-profiles/:customerNo', async (request, reply) => {
    await runExpressHandler(detailProfileHandler, request, reply)
  })

  app.patch('/admin/customer-profiles/:customerNo', async (request, reply) => {
    await runExpressHandler(editProfileHandler, request, reply)
  })

  app.post('/admin/customer-profiles/:customerNo/identities', async (request, reply) => {
    await runExpressHandler(addIdentityHandler, request, reply)
  })

  app.post('/admin/customer-profiles/:customerNo/identities/:id/revoke', async (request, reply) => {
    await runExpressHandler(revokeIdentityHandler, request, reply)
  })

  // /admin/customer-tools/* (2 path entries / 2 endpoints)
  app.get('/admin/customer-tools/search', async (request, reply) => {
    await runExpressHandler(customerSearch, request, reply)
  })

  app.post('/admin/customer-tools/preview-codes', async (request, reply) => {
    await runExpressHandler(issuePreviewCode, request, reply)
  })
}
